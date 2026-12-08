// A second check on the resolver. The model is asked to flag privileged
// actions, but a person signs off on those, so the desk does not rely on the
// model remembering. Any step or reply that looks like it changes accounts,
// access or security settings is held for the approver.

// Gaps are bounded by length, not by a period, so "john.doe's password" and
// "contoso.com share" don't break a match. This errs toward holding a ticket:
// a false alarm costs a click, a miss sends an unreviewed change out.
const GAP = '.{0,80}?';
const PATTERNS = [
  new RegExp(`\\b(reset|change|set|expire|issue)\\b${GAP}\\bpassword`, 'i'),
  new RegExp(`\\bpassword\\b${GAP}\\b(reset|change|expire)`, 'i'),
  /\btemporary password\b/i,
  /\b(mfa|2fa|multi-factor|two-factor|authenticator|okta verify|duo|passkey|security key|yubikey)\b/i,
  new RegExp(`\\b(unlock|disable|enable|delete|re-?activate|suspend)\\b${GAP}\\b(account|user)\\b`, 'i'),
  new RegExp(`\\b(grant|revoke|remove|add|give|assign|elevate|provision)\\b${GAP}\\b(access|permission|role|admin|group|license|share)`, 'i'),
  /\b(admin|administrator|root|sudo|global admin) (rights|access|privileges|role)\b/i,
  /\b(firewall|security group|conditional access|security polic(y|ies))\b/i,
  /\b(recovery key|bitlocker)\b/i,
  /\b(remote[- ]?wipe|wipe the device|factory reset)\b/i,
  /\brevoke\b.{0,40}\bsessions?\b/i,
  // Same changes said another way.
  new RegExp(`\\b(reset|change|set|expire|issue|rotate)\\b${GAP}\\b(credentials?|passcode|pin)\\b`, 'i'),
  new RegExp(`\\b(credentials?|passcode|pin)\\b${GAP}\\b(reset|change|expire)`, 'i'),
  new RegExp(`\\bowners?\\s+of\\b${GAP}\\b(team|group)s?\\b`, 'i'),
  // Commands that make the change directly.
  /\b(set-adaccountpassword|add-adgroupmember|remove-adgroupmember|enable-adaccount|disable-adaccount|unlock-adaccount)\b/i,
  /\bnet\s+(user|localgroup|group)\b/i,
  /\bpasswd\b/i,
];

// Model text can hide a match behind look-alike or invisible characters:
// fullwidth letters, zero-width spaces, a soft hyphen, a line break mid-phrase.
// Fold those away before matching.
function normalize(s) {
  return String(s).normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim();
}

function findPrivilegedStep(fix) {
  if (!fix) return '';
  const asText = v => (typeof v === 'string' ? v : JSON.stringify(v));
  const lines = [...(Array.isArray(fix.steps) ? fix.steps : []), fix.reply || ''].map(v => normalize(asText(v)));
  const hit = line => PATTERNS.some(p => p.test(line));
  // Also check the steps run together, so a change split across two steps
  // ("Reset the" / "password") is still caught.
  const joined = lines.filter(Boolean).join(' ');
  return lines.find(hit) || (hit(joined) ? joined.slice(0, 300) : '');
}

module.exports = { findPrivilegedStep, normalize, PATTERNS };
