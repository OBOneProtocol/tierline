// Restarts, damaged data files and a CLI that never answers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Desk, STATUS, MAX_STEPS } = require('../src/desk');
const { createDemoEngine } = require('../src/engines/demo');
const { createClaudeEngine } = require('../src/engines/claude-cli');

const settle = desk => new Promise(resolve => {
  const check = () => (!desk.busy && desk.queue.length === 0 ? resolve() : setTimeout(check, 5));
  check();
});
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tierline-')), 'tickets.json');

test('a corrupt tickets file is set aside and the desk starts empty', async () => {
  const file = tmpFile();
  fs.writeFileSync(file, '{"seq": 3, "tickets": [{"id": "T-0001", "tit');
  const desk = new Desk({ engine: createDemoEngine({ delayMs: 0 }), file });
  assert.deepEqual(desk.tickets, []);
  assert.ok(desk.recovered && fs.existsSync(desk.recovered), 'the bad copy is kept');
  assert.equal(fs.readFileSync(desk.recovered, 'utf8'), '{"seq": 3, "tickets": [{"id": "T-0001", "tit');
  const t = desk.create({ title: 'Printer offline' });
  await settle(desk);
  assert.equal(t.id, 'T-0001');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).tickets.length, 1);
});

test('a tickets file with the wrong shape is set aside too', () => {
  for (const body of ['null', '[]', '{"tickets": "nope"}', '']) {
    const file = tmpFile();
    fs.writeFileSync(file, body);
    const desk = new Desk({ engine: createDemoEngine({ delayMs: 0 }), file });
    assert.deepEqual(desk.tickets, [], JSON.stringify(body));
    assert.ok(desk.recovered, JSON.stringify(body));
  }
});

test('the model-step count survives a restart', async () => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify({ seq: 1, tickets: [{
    id: 'T-0001', title: 'Outlook crashes on start', details: '', requester: '', status: 'working',
    created: 1, updated: 1, modelSteps: MAX_STEPS - 1, timeline: [],
  }] }));
  let calls = 0;
  const engine = createDemoEngine({ delayMs: 0 });
  const base = engine.run;
  engine.run = (role, t) => { calls++; return base(role, t); };
  const desk = new Desk({ engine, file });
  await new Promise(r => setTimeout(r, 20));
  await settle(desk);
  const t = desk.get('T-0001');
  assert.equal(calls, 1, 'only the one step left under the cap runs');
  assert.equal(t.modelSteps, MAX_STEPS);
  assert.equal(t.status, STATUS.ESCALATED);
  assert.match(t.timeline.at(-1).text, /limit of 12 model steps/);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).tickets[0].modelSteps, MAX_STEPS);
});

// A stand-in for the CLI: answers --help at once, then hangs on the real call
// and writes its pid so the test can check it was killed.
function hangingCli() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tierline-fakecli-'));
  const bin = path.join(dir, 'claude');
  const pidFile = path.join(dir, 'pid');
  fs.writeFileSync(bin, `#!${process.execPath}
if (process.argv.includes('--help')) { console.log('usage'); process.exit(0); }
require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
process.stdin.resume();
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  return { bin, pidFile };
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('a CLI call that hangs times out and the child is killed', async () => {
  const { bin, pidFile } = hangingCli();
  const engine = createClaudeEngine({ bin, lowPriority: false, timeoutMs: 300, models: {} });
  const started = Date.now();
  await assert.rejects(engine.run('intake', { title: 'Printer jams' }), /intake timed out/);
  assert.ok(Date.now() - started < 5000);
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  for (let i = 0; i < 50 && alive(pid); i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(alive(pid), false, 'the hung CLI must not be left running');
});

test('a timed-out step escalates the ticket and the desk moves on', async () => {
  const { bin } = hangingCli();
  const desk = new Desk({ engine: createClaudeEngine({ bin, lowPriority: false, timeoutMs: 200, models: {} }) });
  const a = desk.create({ title: 'VPN drops every hour' });
  const b = desk.create({ title: 'Printer offline' });
  await settle(desk);
  assert.equal(a.status, STATUS.ESCALATED);
  assert.match(a.timeline.at(-1).text, /timed out/);
  assert.equal(b.status, STATUS.ESCALATED, 'the second ticket is still picked up');
  assert.equal(a.modelSteps, 1);
});
