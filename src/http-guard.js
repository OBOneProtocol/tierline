// Request checks for the local server. The desk can approve password resets,
// so a web page open in the same browser must not be able to drive it.
// - Host must be this server's own address (blocks DNS rebinding).
// - Writes must come from this page's origin and be sent as JSON, which a
//   cross-site form or no-cors fetch cannot do without a preflight we never answer.

function allowedHosts(port) {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
}

function checkRequest(req, port) {
  const hosts = allowedHosts(port);
  if (!hosts.has(String(req.headers.host || '').toLowerCase())) {
    return { code: 403, error: 'unknown host' };
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const origin = req.headers.origin;
    if (origin && !hosts.has(origin.toLowerCase().replace(/^https?:\/\//, ''))) {
      return { code: 403, error: 'cross-site request refused' };
    }
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
      return { code: 415, error: 'send JSON' };
    }
  }
  return null;
}

module.exports = { checkRequest, allowedHosts };
