// Rule-based engine for demos and tests. No model, no cost, same output shape
// as the model engine.

const KEYWORDS = {
  access: ['password', 'locked out', 'login', 'log in', 'mfa', 'permission', 'access'],
  network: ['vpn', 'wifi', 'wi-fi', 'internet', 'network', 'dns'],
  hardware: ['printer', 'laptop', 'monitor', 'keyboard', 'battery', 'dock'],
  email: ['email', 'outlook', 'mailbox', 'calendar'],
  software: ['install', 'crash', 'update', 'app', 'license', 'error'],
};

const PLAYBOOK = {
  access: {
    steps: ['Confirm the requester\'s identity with a second factor', 'Reset the password and force change at next sign-in', 'Check the account for lockout sources (old devices, saved credentials)'],
    action: 'Reset password for {requester}',
  },
  network: { steps: ['Check whether others on the same site report the issue', 'Have the user disconnect and reconnect, then renew the address', 'Collect the client log if it still fails'] },
  hardware: { steps: ['Confirm the device model and asset tag', 'Power-cycle and reseat cables or dock', 'Book a swap if the fault persists'] },
  email: { steps: ['Check mailbox size and service status', 'Restart the mail client with a fresh profile', 'Re-sync the calendar if invites are missing'] },
  software: { steps: ['Note the exact error and version', 'Repair or reinstall from the software portal', 'Escalate to the app owner if the error repeats'] },
  other: { steps: ['Ask the requester for more detail', 'Route to the right team once the request is clear'] },
};

function categorize(text) {
  const t = text.toLowerCase();
  for (const [cat, words] of Object.entries(KEYWORDS)) if (words.some(w => t.includes(w))) return cat;
  return 'other';
}

function priority(text) {
  const t = text.toLowerCase();
  if (/(outage|everyone|whole (team|office)|breach|phish)/.test(t)) return { priority: 'P1', reason: 'Many people affected or a security risk' };
  if (/(can't|cannot|locked out|blocked|down)/.test(t)) return { priority: 'P2', reason: 'Requester is blocked' };
  if (/(slow|sometimes|intermittent)/.test(t)) return { priority: 'P3', reason: 'Degraded, not blocked' };
  return { priority: 'P4', reason: 'Request or question' };
}

function createDemoEngine({ delayMs = 600 } = {}) {
  const wait = () => new Promise(r => setTimeout(r, delayMs));
  return {
    name: 'demo',
    async run(role, ticket) {
      await wait();
      const text = `${ticket.title}. ${ticket.details}`;
      if (role === 'intake') {
        const first = text.split(/(?<=[.!?])\s/)[0].trim();
        return { summary: first.length > 140 ? first.slice(0, 139) + '…' : first, category: categorize(text), missing: [] };
      }
      if (role === 'triage') return priority(text);
      if (role === 'resolver') {
        const p = PLAYBOOK[ticket.category] || PLAYBOOK.other;
        return {
          steps: p.steps,
          reply: `Thanks ${ticket.requester || 'there'}, we're on it. Next step: ${p.steps[0].toLowerCase()}.`,
          privilegedAction: p.action ? p.action.replace('{requester}', ticket.requester || 'the requester') : '',
        };
      }
      if (role === 'reviewer') {
        const ok = Array.isArray(ticket.fix && ticket.fix.steps) && ticket.fix.steps.length > 0;
        return ok ? { pass: true } : {
          pass: false,
          reviewNote: {
            problem: 'The proposed fix has no steps',
            likelyCause: 'The resolver returned a reply without working out how to do it',
            requiredChange: `List the steps for this ${ticket.category || 'request'} before replying`,
          },
        };
      }
      throw new Error(`demo engine has no role ${role}`);
    },
  };
}

module.exports = { createDemoEngine, categorize, priority };
