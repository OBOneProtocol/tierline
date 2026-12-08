// Sends one file from public/. Headers go out only once the file is open, so
// a file that vanishes or can't be read gets a clean 404 instead of a hung or
// half-written response (and never an unhandled 'error' that kills the server).
const fs = require('fs');

function serveFile(res, file, headers) {
  const stream = fs.createReadStream(file);
  stream.on('open', () => {
    res.writeHead(200, headers);
    stream.pipe(res);
  });
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    } else {
      res.destroy();
    }
  });
}

module.exports = { serveFile };
