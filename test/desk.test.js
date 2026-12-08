const test = require('node:test');
const assert = require('node:assert/strict');
const { Desk, STATUS, MAX_REVISIONS } = require('../src/desk');
const { createDemoEngine } = require('../src/engines/demo');
const { extractJson } = require('../src/engines/claude-cli');

const fast = () => new Desk({ engine: createDemoEngine({ delayMs: 0 }) });
const settle = desk => new Promise(resolve => {
  const check = () => (!desk.busy && desk.queue.length === 0 ? resolve() : setTimeout(check, 5));
  check();
});

test('a routine ticket resolves without a person', async () => {
  const desk = fast();
  const t = desk.create({ title: 'Printer on floor 2 jams', details: 'Paper jam every few pages', requester: 'Sam' });
  await settle(desk);
  assert.equal(t.status, STATUS.RESOLVED);
  assert.equal(t.category, 'hardware');
  assert.ok(t.fix.steps.length > 0);
  assert.ok(t.timeline.some(e => e.from === 'Reviewer' && e.kind === 'result'));
});

test('a password reset waits for sign-off, then resolves on approve', async () => {
  const desk = fast();
  const t = desk.create({ title: "I'm locked out and can't log in", requester: 'Ana' });
  await settle(desk);
  assert.equal(t.status, STATUS.AWAITING_APPROVAL);
  assert.equal(t.priority, 'P2');
  assert.match(t.fix.privilegedAction, /Reset password for Ana/);
  desk.approve(t.id);
  assert.equal(t.status, STATUS.RESOLVED);
});

test('declining sign-off hands the ticket to a person', async () => {
  const desk = fast();
  const t = desk.create({ title: 'Need a password reset', requester: 'Lee' });
  await settle(desk);
  desk.reject(t.id, 'Identity not confirmed');
  assert.equal(t.status, STATUS.HUMAN);
  assert.throws(() => desk.approve(t.id), /not waiting for approval/);
});

test('take over stops the AI mid-ticket and keeps it with the admin', async () => {
  const desk = new Desk({ engine: createDemoEngine({ delayMs: 30 }) });
  const t = desk.create({ title: 'VPN drops every hour' });
  await new Promise(r => setTimeout(r, 40));   // intake is running or done
  desk.takeOver(t.id);
  await settle(desk);
  assert.equal(t.status, STATUS.HUMAN);
  assert.equal(t.fix, null, 'no fix should be written after take over');
  desk.resolveManually(t.id, 'Replaced the VPN profile');
  assert.equal(t.status, STATUS.RESOLVED);
  assert.equal(t.resolution, 'Replaced the VPN profile');
});

test('a fix gets three revised fixes after it fails review, then a person takes it', async () => {
  const engine = createDemoEngine({ delayMs: 0 });
  const base = engine.run;
  let round = 0;
  engine.run = (role, t) => {
    if (role === 'resolver') return Promise.resolve({ steps: [], reply: '' });
    if (role === 'reviewer') return Promise.resolve({ pass: false, reviewNote: { problem: `No steps, round ${++round}`, likelyCause: 'Resolver skipped the steps', requiredChange: 'List the steps' } });
    return base(role, t);
  };
  const desk = new Desk({ engine });
  const t = desk.create({ title: 'Outlook crashes on start' });
  await settle(desk);
  assert.equal(MAX_REVISIONS, 3);
  assert.equal(t.status, STATUS.ESCALATED);
  assert.equal(t.timeline.filter(e => e.kind === 'rejected').length, MAX_REVISIONS + 1);
  assert.equal(t.reviewNotes.length, MAX_REVISIONS + 1);
  const why = t.timeline.find(e => e.kind === 'escalated').text;
  assert.match(why, /after 3 revised fixes/);
  assert.match(why, /Likely cause/);
});

test('the resolver sees the review notes and a revised fix can pass', async () => {
  const engine = createDemoEngine({ delayMs: 0 });
  const base = engine.run;
  const seen = [];
  engine.run = (role, t) => {
    if (role !== 'resolver') return base(role, t);
    seen.push(t.reviewNotes.length);
    return t.reviewNotes.length === 0 ? Promise.resolve({ steps: [], reply: '' }) : base(role, t);
  };
  const desk = new Desk({ engine });
  const t = desk.create({ title: 'Printer on floor 2 jams', details: 'Paper jam every few pages' });
  await settle(desk);
  assert.deepEqual(seen, [0, 1]);
  assert.equal(t.status, STATUS.RESOLVED);
  assert.match(t.timeline.find(e => e.kind === 'rejected').text, /^Review note 1: The proposed fix has no steps/);
});

test('a failed review with no review note goes to a person instead of another fix', async () => {
  const engine = createDemoEngine({ delayMs: 0 });
  const base = engine.run;
  let fixes = 0;
  engine.run = (role, t) => {
    if (role === 'resolver') fixes++;
    return role === 'reviewer' ? Promise.resolve({ pass: false }) : base(role, t);
  };
  const desk = new Desk({ engine });
  const t = desk.create({ title: 'VPN drops every hour' });
  await settle(desk);
  assert.equal(fixes, 1);
  assert.equal(t.status, STATUS.ESCALATED);
  assert.match(t.timeline.find(e => e.kind === 'escalated').text, /no review note/);
});

test('engine errors escalate instead of crashing the desk', async () => {
  const desk = new Desk({ engine: { name: 'broken', run: () => Promise.reject(new Error('model unavailable')) } });
  const t = desk.create({ title: 'Anything' });
  await settle(desk);
  assert.equal(t.status, STATUS.ESCALATED);
  const next = desk.create({ title: 'Second ticket still gets picked up' });
  await settle(desk);
  assert.equal(next.status, STATUS.ESCALATED);
});

test('release sends a ticket back through the desk', async () => {
  const desk = new Desk({ engine: createDemoEngine({ delayMs: 20 }) });
  const t = desk.create({ title: 'Monitor flickers' });
  await new Promise(r => setTimeout(r, 10));
  desk.stop(t.id);
  await settle(desk);
  assert.equal(t.status, STATUS.STOPPED);
  desk.release(t.id);
  await settle(desk);
  assert.equal(t.status, STATUS.RESOLVED);
});

test('stats count resolved tickets and first-pass rate', async () => {
  const desk = fast();
  desk.create({ title: 'Printer offline' });
  const b = desk.create({ title: 'Locked out of my account' });
  await settle(desk);
  desk.approve(b.id);
  const s = desk.stats();
  assert.equal(s.resolved, 2);
  // The password reset needed a person's sign-off, so only the printer counts.
  assert.equal(s.firstPassRate, 50);
});

test('create rejects an empty title', () => {
  assert.throws(() => fast().create({ title: '  ' }), /title is required/);
});

test('extractJson pulls the object out of a chatty reply', () => {
  assert.deepEqual(extractJson('Sure, here it is:\n{"pass": true, "notes": ""}\nThanks'), { pass: true, notes: '' });
  assert.throws(() => extractJson('no json here'), /no JSON/);
});
