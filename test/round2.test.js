const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { Desk, STATUS, MAX_STEPS } = require('../src/desk');
const { createDemoEngine } = require('../src/engines/demo');
const { findPrivilegedStep } = require('../src/privileged');
const { createClaudeEngine, buildArgs, childEnv, modelsFromEnv } = require('../src/engines/claude-cli');
const { serveFile } = require('../src/static-file');

const settle = desk => new Promise(resolve => {
  const check = () => (!desk.busy && desk.queue.length === 0 ? resolve() : setTimeout(check, 5));
  check();
});
const withEngine = (overrides) => {
  const engine = createDemoEngine({ delayMs: 0 });
  const base = engine.run;
  engine.run = (role, t) => (overrides[role] ? overrides[role](t) : base(role, t));
  return engine;
};

// Privileged-step matching ----------------------------------------------

test('hidden characters and line breaks do not get a privileged step past the desk', () => {
  for (const step of [
    'Re​set the pass‍word',                 // zero-width space and joiner
    'Reset the pass­word',                         // soft hyphen
    'ｒｅｓｅｔ the password',      // fullwidth "reset"
    'Reset the\n\n   password',
  ]) assert.ok(findPrivilegedStep({ steps: [step] }), JSON.stringify(step));
  assert.ok(findPrivilegedStep({ steps: ['Reset the', 'password for Sam'] }), 'split across steps');
});

test('AD cmdlets, net user, passwd and synonyms are held', () => {
  for (const step of [
    'Set-ADAccountPassword -Identity sam -Reset', 'Add-ADGroupMember -Identity Finance -Members sam',
    'Enable-ADAccount sam', 'Unlock-ADAccount -Identity sam', 'Remove-ADGroupMember Finance sam',
    'net user sam * /domain', 'Run passwd for the service account',
    'Reset the credentials for the kiosk', 'Change the passcode on the shared iPad', 'Reset her PIN',
    'Make Dana owner of the Finance team', 'Add Lee as owner of group Sales',
  ]) assert.ok(findPrivilegedStep({ steps: [step] }), step);
});

test('demo playbooks run together are still not held', () => {
  const engine = createDemoEngine({ delayMs: 0 });
  return Promise.all(['hardware', 'network', 'email', 'software', 'other'].map(async category => {
    const fix = await engine.run('resolver', { category, requester: 'Sam' });
    assert.equal(findPrivilegedStep(fix), '', category);
  }));
});

test('every access ticket waits for sign-off, even with harmless steps', async () => {
  const engine = withEngine({
    intake: () => Promise.resolve({ summary: 'Wants a shared drive', category: 'access', missing: [] }),
    resolver: () => Promise.resolve({ steps: ['Check which drive they mean'], reply: 'Which drive?', privilegedAction: '' }),
  });
  const desk = new Desk({ engine });
  const t = desk.create({ title: 'Need the shared drive' });
  await settle(desk);
  assert.equal(t.status, STATUS.AWAITING_APPROVAL);
  assert.match(t.fix.privilegedAction, /access request/);
});

// Desk ----------------------------------------------------------------

test('the resolver reply is typed and capped', async () => {
  const engine = withEngine({ resolver: () => Promise.resolve({ steps: ['Check the cable'], reply: 'y'.repeat(5000) }) });
  const desk = new Desk({ engine });
  const t = desk.create({ title: 'Monitor flickers' });
  await settle(desk);
  assert.equal(t.fix.reply.length, 500);
  const engine2 = withEngine({ resolver: () => Promise.resolve({ steps: ['Check the cable'], reply: { evil: true } }) });
  const desk2 = new Desk({ engine: engine2 });
  const t2 = desk2.create({ title: 'Monitor flickers' });
  await settle(desk2);
  assert.equal(t2.fix.reply, '');
});

test('queued tickets are picked up again after a restart', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tierline-')), 'tickets.json');
  fs.writeFileSync(file, JSON.stringify({ seq: 1, tickets: [{ id: 'T-0001', title: 'Printer on floor 2 jams', details: '', requester: '', status: 'queued', created: 1, updated: 1, timeline: [] }] }));
  const desk = new Desk({ engine: createDemoEngine({ delayMs: 0 }), file });
  await new Promise(r => setTimeout(r, 20));
  await settle(desk);
  assert.equal(desk.get('T-0001').status, STATUS.RESOLVED);
});

test('an error thrown while working a ticket escalates it instead of leaving it stuck', async () => {
  let calls = 0;
  const base = createDemoEngine({ delayMs: 0 });
  const engine = withEngine({ intake: t => (++calls === 1
    ? Promise.resolve({ get summary() { throw new Error('bad shape'); } })
    : base.run('intake', t)) });
  const desk = new Desk({ engine });
  const t = desk.create({ title: 'Anything' });
  await settle(desk);
  assert.equal(t.status, STATUS.ESCALATED);
  assert.match(t.timeline.find(e => e.kind === 'escalated').text, /Desk error: bad shape/);
  const next = desk.create({ title: 'Printer on floor 2 jams' });
  await settle(desk);
  assert.equal(next.status, STATUS.RESOLVED);
});

test('the same review note twice in a row stops early', async () => {
  let fixes = 0;
  const engine = withEngine({ resolver: () => { fixes++; return Promise.resolve({ steps: [], reply: '' }); } });
  const desk = new Desk({ engine });
  const t = desk.create({ title: 'Outlook crashes on start' });
  await settle(desk);
  assert.equal(fixes, 2);
  assert.equal(t.status, STATUS.ESCALATED);
  const e = t.timeline.find(x => x.kind === 'escalated');
  assert.equal(e.to, 'Technician');
  assert.match(e.text, /same note twice in a row/);
});

test('a ticket stops at the step limit, hand-backs included', async () => {
  let round = 0;
  const engine = withEngine({
    resolver: () => Promise.resolve({ steps: [], reply: '' }),
    reviewer: () => Promise.resolve({ pass: false, reviewNote: { problem: `Still no steps (${++round})` } }),
  });
  const desk = new Desk({ engine });
  const t = desk.create({ title: 'Outlook crashes on start' });
  await settle(desk);
  assert.equal(t.modelSteps, 10);
  desk.release(t.id);
  await settle(desk);
  assert.equal(t.modelSteps, MAX_STEPS);
  assert.equal(t.status, STATUS.ESCALATED);
  assert.match(t.timeline.filter(e => e.kind === 'escalated').pop().text, /limit of 12 model steps/);
});

test('first-pass rate leaves out stopped, handed-back and manually resolved tickets', async () => {
  const desk = new Desk({ engine: createDemoEngine({ delayMs: 20 }) });
  const a = desk.create({ title: 'Printer offline' });
  const b = desk.create({ title: 'Monitor flickers' });
  const c = desk.create({ title: 'Keyboard sticks' });
  await new Promise(r => setTimeout(r, 5));
  desk.stop(a.id);
  desk.release(a.id);           // stopped, handed back, then the desk finishes it
  desk.stop(b.id);
  desk.resolveManually(b.id, 'Swapped the cable');
  await settle(desk);
  assert.deepEqual([a.status, b.status, c.status], [STATUS.RESOLVED, STATUS.RESOLVED, STATUS.RESOLVED]);
  assert.ok(b.timeline.some(e => e.kind === 'resolved_manually' && e.from === 'Technician'));
  assert.ok(!b.timeline.some(e => e.kind === 'resolved'));
  assert.equal(desk.stats().firstPassRate, 33);
});

// Model engine --------------------------------------------------------

test('the CLI child gets a minimal env, the prompt on stdin and the per-role model', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tierline-fakecli-'));
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(bin, `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes('--help')) { console.log('  --no-session-persistence   Disable session persistence'); process.exit(0); }
let input = '';
process.stdin.on('data', d => { input += d; });
process.stdin.on('end', () => {
  const report = { env: Object.keys(process.env).sort(), args, input };
  console.log(JSON.stringify({ result: JSON.stringify(report) }));
});
`, { mode: 0o755 });
  process.env.TIERLINE_TEST_SECRET = 'do-not-leak';
  try {
    const engine = createClaudeEngine({ bin, lowPriority: false, models: { resolver: 'opus' } });
    const r = await engine.run('resolver', { title: 'Printer jams on floor 2', details: '' });
    assert.ok(r.env.every(k => ['PATH', 'HOME', 'LANG', '__CF_USER_TEXT_ENCODING'].includes(k)), r.env.join(','));
    assert.ok(!r.env.includes('TIERLINE_TEST_SECRET'));
    assert.match(r.input, /Printer jams on floor 2/);
    assert.ok(!r.args.some(a => /Printer jams/.test(a)), 'prompt must not be in argv');
    assert.ok(r.args.includes('--no-session-persistence'));
    assert.deepEqual(r.args.slice(r.args.indexOf('--model'), r.args.indexOf('--model') + 2), ['--model', 'opus']);
    const t = await engine.run('triage', { title: 'x' });
    assert.ok(!t.args.includes('--model'), 'unset roles use the CLI default');
  } finally {
    delete process.env.TIERLINE_TEST_SECRET;
  }
});

test('the session flag is left out when the CLI does not list it, and odd model names are ignored', () => {
  assert.ok(!buildArgs('intake', {}).includes('--no-session-persistence'));
  assert.deepEqual(childEnv({ PATH: '/bin', HOME: '/h', LANG: 'C', ANTHROPIC_API_KEY: 'k' }), { PATH: '/bin', HOME: '/h', LANG: 'C' });
  assert.deepEqual(modelsFromEnv({ TIERLINE_MODEL_RESOLVER: 'sonnet', TIERLINE_MODEL_TRIAGE: '--dangerously-skip-permissions' }), { resolver: 'sonnet' });
});

// Server --------------------------------------------------------------

test('a static file that cannot be read gets a 404, not a crash', async () => {
  const server = http.createServer((req, res) => serveFile(res, path.join(os.tmpdir(), 'tierline-no-such-file-' + Date.now()), { 'Content-Type': 'text/plain' }));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(res.status, 404);
  } finally {
    server.close();
  }
});
