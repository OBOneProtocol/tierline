# Security

Tierline is a prototype for running on your own machine. Read this before you
point anything real at it.

- **Local only.** The server binds to 127.0.0.1 and refuses requests with any
  other Host header. Don't put it behind a proxy or expose it on a network.
- **No sign-in.** Anyone who can reach the page can approve, decline or take
  over a ticket, and the approver's name is whatever the page sends.
- **Not for real tickets.** Don't enter real names, account details or
  anything confidential. Tickets are stored as plain JSON in `data/`.
- **Privileged actions are never carried out.** Approving a password reset or
  access change records the sign-off and nothing else. There are no
  integrations with a directory, identity provider or ticketing system.
- **Model mode** sends ticket text to whichever model the local CLI is signed
  in to. The demo engine (the default) makes no network calls.

## Reporting a problem

Please report security issues privately through GitHub's private
reporting on this repository (the private reporting button under the
Security tab), not in a public issue.

## Supported versions

There are no releases yet. Fixes land on `main`.
