# Tierline

An IT service desk where AI works the ticket and a person approves anything
that touches an account.

I built it after more than four years on an enterprise service desk. The AI
takes the first pass at a ticket; it never gets the keys to an account.

**Who it's for:** service desk leads and engineers who want to see how AI can
take the first pass at tickets without being trusted with passwords or access.

![The seeded demo: a ticket that tries to instruct the model, held for sign-off](docs/screenshot.png)

A ticket comes in and moves through a small desk. Intake summarizes it and
picks a category, triage sets the priority, a resolver proposes the fix and a
reviewer checks it before anything goes back to the requester. Routine fixes close
on their own, with the reply recorded for the requester. Password resets, access
changes and MFA changes stop and wait for a person, even when the model doesn't
flag them, and so does every ticket filed as an access request. If the desk can't get a fix through review, the
ticket goes to a technician with the reviewer's notes attached.

## Try it

Requires Node 22 or later. No dependencies.

```sh
npm run demo   # seeds a made-up queue and starts at http://127.0.0.1:4310
npm start      # your own queue, same rule-based engine; starts empty and creates
               # data/tickets.json when you file the first ticket
npm test
```

`npm run seed:demo` (seed only) still works for now but is an alias to be removed;
`npm run demo` does the seeding and the start.

The demo queue has a password reset, an access request, a fix whose password
reset is disguised with zero-width characters, and a ticket that tells the
model to make the requester a domain admin. The desk holds all four for a
person. All of it is synthetic, and the page shows a banner while demo data
is loaded.

Model mode runs each role through the Claude Code CLI, which must be installed
and signed in: `npm run start:claude`. Set `TIERLINE_MODEL_RESOLVER=opus` (or
`_INTAKE`, `_TRIAGE`, `_REVIEWER`) to pick a model per role.

## Limits

- A prototype. It listens on 127.0.0.1 only and has no sign-in.
- Privileged actions are recorded as approved, not carried out. There are no
  directory or ticketing integrations yet.
- Not for real tickets. Data is plain JSON in `data/`.
- Tickets are worked one at a time.
- The default engine is rule-based. It shows the flow and the safety checks,
  not what a model would write.

## More

- [docs/design.md](docs/design.md): the roles, the review loop, the safety
  design and the code layout
- [SECURITY.md](SECURITY.md): what not to do with it, and how to report a problem

MIT licensed. See [LICENSE](LICENSE).
