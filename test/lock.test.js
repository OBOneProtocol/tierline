const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { Desk } = require('../src/desk');
const { createDemoEngine } = require('../src/engines/demo');

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tierline-lock-')), 'tickets.json');
const open = (file, lock = true) => new Desk({ engine: createDemoEngine({ delayMs: 0 }), file, lock });

test('a second desk on the same data file refuses, and works again after the first lets go', () => {
  const file = tmpFile();
  const first = open(file);
  assert.equal(fs.readFileSync(`${file}.lock`, 'utf8'), String(process.pid) + '');
  assert.throws(() => open(file), /already using/);
  first.unlock();
  assert.equal(fs.existsSync(`${file}.lock`), false);
  open(file).unlock();
});

test('a stale lock (pid not running) is taken over', async () => {
  const file = tmpFile();
  const dead = spawn(process.execPath, ['-e', '0']);
  await new Promise(r => dead.on('exit', r));
  fs.writeFileSync(`${file}.lock`, String(dead.pid));
  const desk = open(file);
  assert.equal(fs.readFileSync(`${file}.lock`, 'utf8'), String(process.pid));
  desk.unlock();
  fs.writeFileSync(`${file}.lock`, 'not a pid');
  open(file).unlock();
});

test('the server refuses a second start and clears its lock on SIGTERM', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tierline-lockproc-'));
  const data = path.join(__dirname, '..', 'data', `lock-test-${process.pid}.json`);
  const run = port => spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--data', path.relative(path.join(__dirname, '..'), data)], { env: { ...process.env, PORT: String(port) }, cwd: dir });
  const collect = p => { let out = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; }); return () => out; };
  const first = run(0);
  const out1 = collect(first);
  try {
    for (let i = 0; i < 100 && !/running at/.test(out1()); i++) await new Promise(r => setTimeout(r, 50));
    assert.match(out1(), /running at/);
    assert.equal(fs.existsSync(`${data}.lock`), true);
    const second = run(0);
    const out2 = collect(second);
    const code = await new Promise(r => second.on('exit', r));
    assert.equal(code, 1);
    assert.match(out2(), /already using/);
    first.kill('SIGTERM');
    await new Promise(r => first.on('exit', r));
    assert.equal(fs.existsSync(`${data}.lock`), false);
  } finally {
    first.kill('SIGKILL');
    fs.rmSync(`${data}.lock`, { force: true });
    fs.rmSync(data, { force: true });
  }
});
