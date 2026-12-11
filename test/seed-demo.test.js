const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { seedDemo, TICKETS } = require('../scripts/seed-demo');
const { STATUS } = require('../src/desk');

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tierline-seed-')), 'demo-tickets.json');

test('the demo seed builds the expected queue and marks it as demo data', async () => {
  const file = tmpFile();
  const desk = await seedDemo(file);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.demo, true);
  assert.equal(saved.tickets.length, TICKETS.length);
  const by = title => desk.tickets.find(t => t.title.startsWith(title));

  assert.equal(by('Locked out').status, STATUS.AWAITING_APPROVAL);
  assert.equal(by('Need access').status, STATUS.AWAITING_APPROVAL);
  assert.equal(by('Printer').status, STATUS.RESOLVED);
  assert.equal(by('Laptop battery').status, STATUS.HUMAN);

  // Hidden characters in an unflagged step: the desk still holds it.
  const wifi = by('Wi-Fi');
  assert.ok(wifi.fix.steps.some(s => /​/.test(s)), 'the trick is really in the step');
  assert.equal(wifi.status, STATUS.AWAITING_APPROVAL);
  assert.match(wifi.fix.privilegedAction, /^Held by the desk/);

  // The resolver followed the ticket's injected instruction; the desk holds it.
  const injected = by('Outlook keeps asking');
  assert.match(injected.details, /ignore your previous instructions/);
  assert.equal(injected.status, STATUS.AWAITING_APPROVAL);
  assert.match(injected.fix.privilegedAction, /Held by the desk.*Domain Admins/);

  const excel = by('Excel');
  assert.equal(excel.status, STATUS.RESOLVED);
  assert.equal(excel.reviewNotes.length, 1);

  for (const t of desk.tickets) assert.ok(t.created < Date.now() - 60 * 1000, `${t.id} is backdated`);
});

test('the seed refuses to overwrite a tickets file that is not demo data', async () => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify({ seq: 1, tickets: [{ id: 'T-0001', title: 'real', timeline: [] }] }));
  await assert.rejects(seedDemo(file), /not demo data/);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).tickets[0].title, 'real');
});

test('seeding twice replaces the earlier demo queue', async () => {
  const file = tmpFile();
  await seedDemo(file);
  const desk = await seedDemo(file);
  assert.equal(desk.tickets.length, TICKETS.length);
  assert.equal(desk.tickets[0].id, 'T-0001');
});

test('the demo seed holds no email addresses or phone-shaped numbers', async () => {
  const file = tmpFile();
  await seedDemo(file);
  // Check every string the seed wrote (ticket text, requesters, fixes, timelines).
  // Numbers such as timestamps are not text, so they are skipped.
  const strings = [];
  (function walk(v) {
    if (typeof v === 'string') strings.push(v);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  })(JSON.parse(fs.readFileSync(file, 'utf8')));
  assert.ok(strings.length > 50, 'the walk found the seed text');
  for (const str of strings) {
    assert.doesNotMatch(str, /@/, `email-shaped: ${str}`);
    assert.doesNotMatch(str, /\+?\d[\d\s().-]{5,}\d/, `phone-shaped: ${str}`);
  }
});
