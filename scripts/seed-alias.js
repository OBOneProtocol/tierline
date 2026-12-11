#!/usr/bin/env node
// `npm run seed:demo` is kept for one more release. `npm run demo` seeds and starts.
const { spawnSync } = require('child_process');
const path = require('path');
console.log('seed:demo is an alias kept for one more release. `npm run demo` seeds the demo queue and starts the server in one step.');
const r = spawnSync(process.execPath, [path.join(__dirname, 'seed-demo.js'), ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status === null ? 1 : r.status);
