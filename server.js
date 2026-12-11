// Local web server for the desk. Binds to 127.0.0.1 only; there is no login yet.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Desk } = require('./src/desk');
const { ROLES } = require('./src/roles');
const { createDemoEngine } = require('./src/engines/demo');
const { createClaudeEngine } = require('./src/engines/claude-cli');
const { checkRequest } = require('./src/http-guard');
const { serveFile } = require('./src/static-file');

const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const MAX_BODY = 64 * 1024;

// Never render inside another site's frame (no clickjacking the Approve button).
const SAFE_HEADERS = { 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff' };

function send(res, code, body, extra = {}) {
  res.writeHead(code, { 'Content-Type': 'application/json', ...SAFE_HEADERS, ...extra });
  res.end(JSON.stringify(body));
}

class RequestError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    let tooLarge = false;
    req.on('data', c => {
      if (tooLarge) return;
      data += c;
      // Stop keeping the body but let it drain, so the client still gets the 413.
      if (data.length > MAX_BODY) { tooLarge = true; data = ''; reject(new RequestError(413, 'request too large')); }
    });
    req.on('end', () => {
      if (tooLarge) return;
      try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new RequestError(400, 'invalid JSON')); }
    });
  });
}

// There's no sign-in yet, so the name is only what the page claims. Keep it short and plain.
const who = (b, fallback) => (typeof b.by === 'string' && b.by.trim() ? b.by.trim().slice(0, 60) : fallback);

// The rule-based demo engine is the default; model mode is opt-in.
function engineFromEnv(env = process.env) {
  return env.TIERLINE_ENGINE === 'claude' ? createClaudeEngine({ bin: env.CLAUDE_BIN || 'claude' }) : createDemoEngine();
}

function createApp({ engine = createDemoEngine(), file = null, lock = false } = {}) {
  const desk = new Desk({ engine, file, lock });

  const clients = new Set();
  function broadcast(type, payload) {
    const msg = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of clients) res.write(msg);
  }
  desk.on('update', t => broadcast('ticket', { ticket: t, stats: desk.stats() }));
  desk.on('roles', active => broadcast('roles', active));

  const ACTIONS = {
    approve: (id, b) => desk.approve(id, who(b, 'Approver')),
    reject: (id, b) => desk.reject(id, typeof b.reason === 'string' ? b.reason.slice(0, 500) : '', who(b, 'Approver')),
    takeover: (id, b) => desk.takeOver(id, who(b, 'Technician')),
    stop: (id, b) => desk.stop(id, who(b, 'Technician')),
    release: (id, b) => desk.release(id, who(b, 'Technician')),
    resolve: (id, b) => desk.resolveManually(id, b.text, who(b, 'Technician')),
  };

  const server = http.createServer(async (req, res) => {
    const refused = checkRequest(req, server.address().port);
    if (refused) return send(res, refused.code, { error: refused.error });
    const url = new URL(req.url, `http://${req.headers.host}`);
    try {
      if (req.method === 'GET' && url.pathname === '/api/state') {
        return send(res, 200, { engine: engine.name, demo: desk.demo, firstRun: desk.firstRun && desk.tickets.length === 0, roles: ROLES, tickets: desk.tickets, stats: desk.stats(), active: desk.active });
      }
      if (req.method === 'GET' && url.pathname === '/api/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', ...SAFE_HEADERS });
        res.write('retry: 2000\n\n');
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/tickets') {
        return send(res, 201, desk.create(await readBody(req)));
      }
      const m = url.pathname.match(/^\/api\/tickets\/(T-\d+)\/(\w+)$/);
      if (req.method === 'POST' && m && Object.hasOwn(ACTIONS, m[2])) {
        return send(res, 200, ACTIONS[m[2]](m[1], await readBody(req)));
      }
      if (req.method === 'GET') {
        const file = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
        if (file.startsWith(PUBLIC + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile()) {
          return serveFile(res, file, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', ...SAFE_HEADERS });
        }
      }
      send(res, 404, { error: 'not found' });
    } catch (e) {
      send(res, e.code === 413 ? 413 : 400, { error: e.message }, e.code === 413 ? { Connection: 'close' } : {});
    }
  });

  // End open event streams first; they would otherwise keep close() waiting.
  function close() {
    for (const res of clients) res.end();
    clients.clear();
    desk.unlock();
    return new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); });
  }

  return { server, desk, close };
}

// `--engine NAME` and `--data FILE` set the same things as TIERLINE_ENGINE and
// TIERLINE_DATA, so the npm scripts need no inline env vars (those fail in cmd.exe).
function envWithFlags(argv = process.argv.slice(2), env = process.env) {
  const out = { ...env };
  for (let i = 0; i < argv.length - 1; i++) {
    if (argv[i] === '--engine') out.TIERLINE_ENGINE = argv[i + 1];
    if (argv[i] === '--data') out.TIERLINE_DATA = argv[i + 1];
  }
  return out;
}

// The data file must live in this repo's data/ directory and end in .json.
// Anything else (a path outside data/, another extension) is refused.
function resolveDataFile(value, root = __dirname) {
  const dir = path.join(root, 'data');
  const file = path.resolve(root, value || path.join('data', 'tickets.json'));
  const rel = path.relative(dir, file);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || path.extname(file) !== '.json') {
    throw new Error(`--data must be a .json file inside ${dir}, got: ${value}`);
  }
  return file;
}

// Listens on this machine only. Port 0 picks a free port (the tests use it).
function listen(app, port) {
  return new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(port, '127.0.0.1', () => resolve(app.server.address().port));
  });
}

if (require.main === module) {
  const env = envWithFlags();
  const port = Number(env.PORT || 4310);
  let file;
  try {
    file = resolveDataFile(env.TIERLINE_DATA);
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  let app;
  try {
    app = createApp({ engine: engineFromEnv(env), file, lock: true });
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  // Release the lock on the way out. Exit handlers must be synchronous.
  process.on('exit', () => app.desk.unlock());
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
  if (app.desk.recovered) console.warn(`Could not read ${file}; moved it to ${app.desk.recovered} and started with no tickets.`);
  if (app.desk.firstRun) console.log('No tickets yet. Run `npm run demo` to try the desk with a made-up queue.');
  listen(app, port).then(p => {
    console.log(`Tierline running at http://127.0.0.1:${p} (engine: ${app.desk.engine.name}${app.desk.demo ? ', demo data' : ''})`);
  }, e => {
    console.error(`Could not start on port ${port}: ${e.message}`);
    process.exit(1);
  });
}

module.exports = { createApp, listen, engineFromEnv, envWithFlags, resolveDataFile };
