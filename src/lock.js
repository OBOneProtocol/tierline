// A pid lock file next to the data file, so two servers don't write the same tickets.
const fs = require('fs');
const path = require('path');

// Files this process holds, so a second Desk in the same process is refused too.
const held = new Set();

function running(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// Returns a function that releases the lock. Throws if a live process holds it.
function acquireLock(file) {
  const lock = `${file}.lock`;
  if (held.has(lock)) throw new Error(`Another Tierline desk in this process is already using ${file}.`);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
      held.add(lock);
      return () => {
        held.delete(lock);
        try { if (fs.readFileSync(lock, 'utf8').trim() === String(process.pid)) fs.unlinkSync(lock); } catch {}
      };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const pid = Number.parseInt(fs.readFileSync(lock, 'utf8'), 10);
      if (Number.isInteger(pid) && pid !== process.pid && running(pid)) {
        throw new Error(`Another Tierline server (pid ${pid}) is already using ${file}. Stop it first, or use a different --data file.`);
      }
      // Stale: the process is gone (or the file is junk). Take it over.
      fs.rmSync(lock, { force: true });
    }
  }
  throw new Error(`Could not take the lock ${lock}`);
}

module.exports = { acquireLock };
