// The desk is a small team. Each role has one job and hands the ticket on.
// The dispatcher runs the order; the approver is always a person.

const ROLES = [
  { id: 'dispatcher', name: 'Dispatcher', job: 'Runs the ticket through the desk in order' },
  { id: 'intake', name: 'Intake', job: 'Reads the request and writes a clean summary' },
  { id: 'triage', name: 'Triage', job: 'Sets priority and picks the queue' },
  { id: 'resolver', name: 'Resolver', job: 'Works out the fix and the steps' },
  { id: 'reviewer', name: 'Reviewer', job: 'Checks the fix before it goes out' },
  { id: 'approver', name: 'Approver', job: 'Signs off on privileged actions', human: true },
];

const CATEGORIES = ['access', 'network', 'hardware', 'software', 'email', 'other'];

// Instructions used when a real model does the work. Each role answers in JSON
// so the dispatcher can check the shape before passing the ticket on.
const INSTRUCTIONS = {
  intake: `You are the intake step of an IT service desk. Read the request and reply with JSON only:
{"summary": "<one sentence>", "category": "${CATEGORIES.join('|')}", "missing": ["<details the requester left out>"]}`,
  triage: `You are the triage step of an IT service desk. Given the ticket, reply with JSON only:
{"priority": "P1|P2|P3|P4", "reason": "<short reason>"}
P1 = many people blocked or a security issue. P2 = one person fully blocked. P3 = degraded. P4 = request or question.`,
  resolver: `You are the resolver on an IT service desk. Propose a fix. Reply with JSON only:
{"steps": ["<step>", "..."], "reply": "<message to the requester>", "privilegedAction": "<action that needs sign-off, or empty>"}
Anything that changes accounts, access, passwords or security settings is a privileged action.
If the ticket lists missing details, the reply asks the requester for them.
If the ticket has reviewNotes, earlier fixes failed review. Each note names the problem, the likely cause and the change required. Fix every problem, deal with its cause, and make each required change. Do not send back a fix that already failed.`,
  reviewer: `You review a proposed fix on an IT service desk before it is sent. Reply with JSON only:
{"pass": true|false, "reviewNote": {"problem": "<what is wrong, citing the step or reply>", "likelyCause": "<why it went wrong>", "requiredChange": "<what the next fix must do differently>"}}
Fail it if the steps do not address the request, skip a needed sign-off, or the reply promises something the steps do not do. A failed review needs all three fields; leave reviewNote out only when the fix passes.`,
};

module.exports = { ROLES, CATEGORIES, INSTRUCTIONS };
