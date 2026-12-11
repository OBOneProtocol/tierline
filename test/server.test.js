// HTTP-level tests: a real server on a free port, driven over the socket.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createApp, listen, engineFromEnv, envWithFlags, resolveDataFile } = require('../server');
const { createDemoEngine } = require('../src/engines/demo');

function request(port, method, urlPath, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: {
      host: `127.0.0.1:${port}`,
      ...(payload != null ? { 'content-type': 'application/json' } : {}),
      ...headers,
    } }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text: data, json });
      });
    });
    req.on('error', reject);
    if (payload != null) req.end(payload); else req.end();
  });
}

const settle = desk => new Promise(resolve => {
  const check = () => (!desk.busy && desk.queue.length === 0 ? resolve() : setTimeout(check, 5));
  check();
});

async function start(t, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tierline-http-'));
  const app = createApp({ engine: createDemoEngine({ delayMs: 0 }), file: path.join(dir, 'tickets.json'), ...opts });
  const port = await listen(app, 0);
  t.after(() => app.close());
  return { app, port, dir };
}

test('--data must be a .json file inside data/', () => {
  const root = path.resolve(__dirname, '..');
  assert.throws(() => resolveDataFile('../package.json'), /--data must be/);
  assert.throws(() => resolveDataFile('data/../package.json'), /--data must be/);
  assert.throws(() => resolveDataFile(path.join(os.tmpdir(), 'x.json')), /--data must be/);
  assert.throws(() => resolveDataFile('data/x.txt'), /--data must be/);
  assert.throws(() => resolveDataFile('data'), /--data must be/);
  assert.equal(resolveDataFile('data/x.json'), path.join(root, 'data', 'x.json'));
  assert.equal(resolveDataFile(), path.join(root, 'data', 'tickets.json'));
});

test('server.js exits with an error for --data ../package.json', () => {
  const r = require('child_process').spawnSync(process.execPath,
    [path.join(__dirname, '..', 'server.js'), '--data', '../package.json'], { encoding: 'utf8', timeout: 5000 });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--data must be/);
});

test('--engine and --data flags override the env vars', () => {
  assert.deepEqual(envWithFlags([], { PORT: '1' }), { PORT: '1' });
  const e = envWithFlags(['--engine', 'claude', '--data', 'data/demo-tickets.json'], { TIERLINE_ENGINE: 'demo' });
  assert.equal(e.TIERLINE_ENGINE, 'claude');
  assert.equal(e.TIERLINE_DATA, 'data/demo-tickets.json');
  assert.equal(engineFromEnv(e).name, 'claude-cli');
});

test('the server listens on this machine only and defaults to the demo engine', async t => {
  const { app, port } = await start(t);
  assert.equal(app.server.address().address, '127.0.0.1');
  assert.equal(engineFromEnv({}).name, 'demo');
  assert.equal(engineFromEnv({ TIERLINE_ENGINE: 'something-else' }).name, 'demo');
  assert.equal(engineFromEnv({ TIERLINE_ENGINE: 'claude' }).name, 'claude-cli');
  const res = await request(port, 'GET', '/api/state');
  assert.equal(res.status, 200);
  assert.equal(res.json.engine, 'demo');
  assert.equal(res.json.demo, false);
  assert.deepEqual(res.json.tickets, []);
});

test('a ticket posted over HTTP is worked, and a password reset is approved over HTTP', async t => {
  const { app, port } = await start(t);
  const printer = await request(port, 'POST', '/api/tickets', { body: { title: 'Printer on floor 2 jams', requester: 'Sam' } });
  assert.equal(printer.status, 201);
  assert.match(printer.json.id, /^T-\d{4}$/);
  const reset = await request(port, 'POST', '/api/tickets', { body: { title: "Locked out, can't log in", requester: 'Ana' } });
  await settle(app.desk);

  const state = (await request(port, 'GET', '/api/state')).json;
  const byId = Object.fromEntries(state.tickets.map(x => [x.id, x]));
  assert.equal(byId[printer.json.id].status, 'resolved');
  assert.equal(byId[reset.json.id].status, 'awaiting_approval');

  const approved = await request(port, 'POST', `/api/tickets/${reset.json.id}/approve`, { body: { by: 'Dana' } });
  assert.equal(approved.status, 200);
  assert.equal(approved.json.status, 'resolved');
  assert.ok(approved.json.timeline.some(e => e.kind === 'approved' && e.from === 'Dana'));

  const again = await request(port, 'POST', `/api/tickets/${reset.json.id}/approve`, { body: {} });
  assert.equal(again.status, 400);
  assert.match(again.json.error, /not waiting for approval/);
});

test('requests from another host, another origin or not sent as JSON are refused', async t => {
  const { app, port } = await start(t);
  assert.equal((await request(port, 'GET', '/api/state', { headers: { host: `evil.example:${port}` } })).status, 403);
  const cross = await request(port, 'POST', '/api/tickets', { body: { title: 'x' }, headers: { origin: 'https://evil.example' } });
  assert.equal(cross.status, 403);
  const form = await request(port, 'POST', '/api/tickets', { body: 'title=x', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(form.status, 415);
  assert.equal(app.desk.tickets.length, 0, 'no refused request may create a ticket');
});

test('bad bodies, unknown tickets and unknown routes get clean errors', async t => {
  const { app, port } = await start(t);
  const badJson = await request(port, 'POST', '/api/tickets', { body: '{"title": ' });
  assert.equal(badJson.status, 400);
  assert.equal(badJson.json.error, 'invalid JSON');
  const noTitle = await request(port, 'POST', '/api/tickets', { body: { title: '   ' } });
  assert.equal(noTitle.status, 400);
  const huge = await request(port, 'POST', '/api/tickets', { body: { title: 'x', details: 'y'.repeat(70 * 1024) } });
  assert.equal(huge.status, 413);
  assert.equal((await request(port, 'POST', '/api/tickets/T-9999/approve', { body: {} })).json.error, 'no ticket T-9999');
  assert.equal((await request(port, 'POST', '/api/tickets/T-0001/constructor', { body: {} })).status, 404);
  assert.equal((await request(port, 'GET', '/api/nope')).status, 404);
  assert.equal(app.desk.tickets.length, 0);
});

test('the page is served with anti-framing headers and files outside public/ are not', async t => {
  const { port } = await start(t);
  const page = await request(port, 'GET', '/');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-type'], /text\/html/);
  assert.equal(page.headers['x-frame-options'], 'DENY');
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.match(page.text, /<title>Tierline<\/title>/);
  for (const p of ['/../server.js', '/%2e%2e/server.js', '/..%2fpackage.json']) {
    assert.equal((await request(port, 'GET', p)).status, 404, p);
  }
});

test('the event stream sends ticket updates as they happen', async t => {
  const { port } = await start(t);
  const events = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/events', headers: { host: `127.0.0.1:${port}` } }, res => {
      assert.equal(res.headers['content-type'], 'text/event-stream');
      let data = '';
      res.on('data', c => {
        data += c;
        if (/event: ticket\ndata: .*"resolved"/.test(data)) { req.destroy(); resolve(data); }
      });
    });
    req.on('error', e => (e.code === 'ECONNRESET' ? null : reject(e)));
    req.end();
    setTimeout(() => request(port, 'POST', '/api/tickets', { body: { title: 'Monitor flickers' } }), 20);
  });
  assert.match(events, /event: ticket/);
});

test('a demo data file is reported to the page', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tierline-http-'));
  const file = path.join(dir, 'tickets.json');
  fs.writeFileSync(file, JSON.stringify({ demo: true, seq: 0, tickets: [] }));
  const { port, app } = await start(t, { file });
  assert.equal((await request(port, 'GET', '/api/state')).json.demo, true);
  await request(port, 'POST', '/api/tickets', { body: { title: 'Printer offline' } });
  await settle(app.desk);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).demo, true, 'the flag survives a save');
});

test('first run: no data file starts an empty desk with a hint, and the file appears on the first ticket', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tierline-first-'));
  const file = path.join(dir, 'data', 'tickets.json');
  const app = createApp({ engine: createDemoEngine({ delayMs: 0 }), file });
  const port = await listen(app, 0);
  try {
    assert.equal(fs.existsSync(file), false);
    let state = (await request(port, 'GET', '/api/state')).json;
    assert.deepEqual(state.tickets, []);
    assert.equal(state.firstRun, true);
    assert.equal(state.demo, false);
    assert.equal((await request(port, 'POST', '/api/tickets', { body: { title: 'Mouse stopped working', details: 'USB mouse, no light.', requester: 'Sam' } })).status, 201);
    assert.equal(fs.existsSync(file), true);
    state = (await request(port, 'GET', '/api/state')).json;
    assert.equal(state.firstRun, false);
  } finally {
    await app.close();
  }
});

test('an existing data file is not a first run', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tierline-notfirst-'));
  const file = path.join(dir, 'tickets.json');
  fs.writeFileSync(file, JSON.stringify({ seq: 0, tickets: [] }));
  const app = createApp({ engine: createDemoEngine({ delayMs: 0 }), file });
  const port = await listen(app, 0);
  try {
    assert.equal((await request(port, 'GET', '/api/state')).json.firstRun, false);
  } finally {
    await app.close();
  }
});
