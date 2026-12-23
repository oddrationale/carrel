# Contributing to Carrel

Thanks for your interest in Carrel. It's early in development and changing quickly, so for now I'm not
taking pull requests. Opening them is limited to the repository's collaborators. That may change once
things settle down.

Issues are very welcome.

## Reporting a bug

[Open an issue](https://github.com/oddrationale/carrel/issues/new) and include:

- what you did, what you expected, and what happened instead
- the Carrel version (shown in Settings on the web) and whether it's the web app or the Android app
- how you run the server (Docker, Podman, compose) and where your book files live (disk or a bucket)
- any error message or server log lines, with addresses, emails and tokens removed

Please search [existing issues](https://github.com/oddrationale/carrel/issues) first and add to one that
matches.

## Suggesting a feature

Open an issue that describes the problem you want solved and how you'd use it. The
[roadmap](https://github.com/oddrationale/carrel/milestones) and the
[Product overview](https://github.com/oddrationale/carrel/wiki/Product-overview) show where Carrel is
headed, and [Design decisions](https://github.com/oddrationale/carrel/wiki/Design-decisions) explains
choices that are deliberate (no streaks or nagging, AI off until you turn it on, and so on).

## Security problems

Please don't put security problems in a public issue. Report them privately through
[GitHub's private vulnerability reporting](https://github.com/oddrationale/carrel/security/advisories/new).

## Running it yourself

You're welcome to fork Carrel and change it for your own use under the [MIT licence](LICENSE). The
[Development](https://github.com/oddrationale/carrel/wiki/Development) page covers setup (all you need is
[mise](https://mise.jdx.dev) and Docker or Podman), tests and releases.
