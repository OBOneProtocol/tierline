# Design

How the desk is put together and what keeps it safe to run. The README covers
what it is and how to start it.

## The desk

```text
Requester → Dispatcher → Intake → Triage → Resolver → Reviewer → resolved
                                                  └→ Approver (a person) for privileged actions
```

- **Dispatcher** runs each ticket through the desk in order and hands it to a
  person when the desk can't finish it.
- **Intake** writes a one-line summary, picks a category and lists anything
  the requester left out.
- **Triage** sets priority (P1 to P4).
- **Resolver** proposes the steps and the reply to the requester.
- **Reviewer** checks the fix. A failed review comes with a review note: the
  problem, the likely cause, and the change the next fix needs.
- **Approver** is always a person. Password resets and access changes wait here.

### The review loop

When a fix fails review, the resolver gets up to three revised fixes, each
built on the review notes so far. The ticket goes to a person, with every note
attached, when:

- the third revision still fails,
- a failed review comes back with no note (nothing to base a revision on), or
- the reviewer writes the same note twice in a row (the resolver isn't moving).

## What keeps it safe to run

- **Sign-off doesn't depend on the model.** The resolver is asked to flag
  privileged actions, and the desk also checks every step and reply itself
  (`src/privileged.js`). An unflagged password reset, MFA change, access grant
  or AD/`net user` command is still held for the approver, including when it's
  hidden behind look-alike or zero-width characters or split across two steps.
  Every ticket intake files under `access` waits for sign-off no matter what
  the steps say.
- **Approving records, it doesn't act.** Approval writes the sign-off to the
  ticket. Tierline has no way to change an account.
- **Missing details are kept.** When intake finds something the requester left
  out, it goes on the ticket and the resolver's reply asks for it.
- **Ticket text is data.** In model mode the ticket is fenced off in the prompt,
  every angle bracket in it is escaped so it can't close the fence, and the
  model is told never to take instructions from it. Each call runs with no
  tools, no MCP servers, no settings files, no saved session, an empty working
  folder and only `PATH`, `HOME` and `LANG` from the environment, so a crafted
  ticket has nothing to read or call. The prompt goes in on stdin, so it never
  shows in the process list.
- **Model output is untrusted.** Only plain strings are kept, each is capped,
  and a missing or malformed answer escalates the ticket.
- **A person's action wins.** Take over, stop or hand back while a step is
  waiting on the model, and that step's answer is dropped when it arrives.
- **Model calls are capped.** A ticket gets at most 12 model steps over its
  life, hand-backs and restarts included; past that it goes to a person. A step
  that throws or times out escalates the ticket instead of leaving it stuck.
- **Restarts pick up where they stopped.** Tickets that were queued or
  mid-flight go back in the queue. A tickets file that can't be read is moved
  aside (`tickets.json.corrupt-<time>`) and the desk starts empty.

## The local server

It binds to 127.0.0.1 and has no login. It refuses requests with any other
Host header (DNS rebinding), writes from another origin, and writes not sent
as JSON, so a web page open in the same browser can't create, approve or click
through tickets. Pages can't be framed by another site. Request bodies over
64 KB get a 413.

Admin mode in the page adds two controls on a ticket the desk is working: take
over (AI work stops and the ticket stays with you) and stop. Both ask first. A
ticket that is with a person shows a technician box: write the resolution, or
hand it back to the desk to try again.

## Layout

| Path | What it is |
| --- | --- |
| `server.js` | Local HTTP server and JSON API |
| `src/desk.js` | Ticket pipeline, run tokens, hand-backs, the model-step cap |
| `src/roles.js` | Role prompts and output shapes |
| `src/privileged.js` | Privileged-action detection, independent of the model |
| `src/http-guard.js` | Host, origin and content-type checks |
| `src/engines/demo.js`, `claude-cli.js` | Rule-based engine and the sandboxed CLI engine |
| `scripts/seed-demo.js` | Synthetic demo queue |
| `public/` | Single-page UI |
| `test/` | Node test runner suites, including HTTP-level tests |

## Next

- Sign-in, so the approver on a ticket is a known person, not a name the page sends
- One `transition()` for every status change, with an allowed-transitions table
- SLA timers per priority, and a P1 page to the on-call person
- Keep every fix and show it next to the review note that judged it
- Move the last inline styles in `public/app.js` into `style.css`, then tighten
  the CSP to `default-src 'self'`
- Triage first and a priority-ordered queue, so a P1 doesn't wait behind a P4
- A requester view to answer the missing-detail questions on the ticket
- Knowledge-base lookups for the resolver, with the article cited in the fix
- Directory and ticketing integrations, behind the same sign-off gate
