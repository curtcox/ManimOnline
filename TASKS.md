# Manim Online: work

The work list for this repository, in [Tasklines](https://github.com/curtcox/todo/blob/v0.2.0/docs/formats/tasklines.md):
the only record of what is done and what is left. [docs/completion.md](docs/completion.md) holds the
acceptance gates and parity measurements; [docs/rendering.md](docs/rendering.md) the supported features
and known gaps (a scene that runs in Community 0.22 but fails here is a compatibility bug). The
video series is in [video-series/](video-series/README.md). Agents: see "Work tracking" in
[AGENTS.md](AGENTS.md).

Published at https://manim.hashbin.page/, with the recovery copy at https://curtcox.github.io/ManimOnline/.
This list started on 2026-12-12; its first tasks come from docs/completion.md's "Open work" and the
declared deviations.

- @curt Owner can:decide,review,release,secrets,ops,legal
- @claude Coding agent can:js,css,html,python,tests,docs
- @fragmentkit Fragment Kit, in ../Tools-for-pages-with-state-in-URL-fragments

## Open work

- [x] Video series: thirteen episodes published on YouTube ^video-series
- [ ] Live production checks: HashBin Publish save and reload, shortening services, deployment behavior ^live-checks who:claude
  Owner 2026-12-31 (asked in session): agents may do this, production steps included. Limits: at most $25 in total across all repositories, from credit already there; never add money; no test that trips the emergency brake; the owner approves sign-ins. Hand back what only the owner can do.
- [-] Real-browser coverage: Safari and Firefox releases, native phones, offline disconnection and eviction ^browser-coverage needs:ops who:curt
  Owner 2026-12-31 (asked in session): close the small device checks and say in the docs what has not been tried on real hardware. A bug report reopens it.

## Ecosystem principles

One task per declared deviation's plan (AGENTS.md, "Deviations"). When a task is done, remove
its deviation from AGENTS.md in the same commit.

- [x] Limit `?url=` to same-origin gallery paths or require an explicit Load, and steer external sources to CID links ^remote-url done:2027-01-01
  §5.4, §5.1. A `?url=` link fetches and renders source from any URL on load; the CSP allows `connect-src https:` for it.
  Done: Done 2026-12-31: a ?url= link loads this site's own files at once; for any other site the editor names the address and fetches nothing until the reader presses Load (src/remote-source.js). Tested in chromium, firefox and webkit. connect-src stays https: for it.
- [x] Generate the CSP in `index.html` and `gallery.html` from `fragment-kit.config.json` ^csp-config done:2027-01-01
  §3.2.1. It hard-codes `https://ai.hashbin.page` and the content hosts, so a fork must edit HTML.
  Done: Done 2026-12-31: scripts/csp.mjs writes both policies from scripts/csp.json and the hosts in fragment-kit.config.json; npm run check refuses a stale page.
- [ ] Audit §5.3, §5.5, §6.2, §6.3, §7.1, §7.6 (Manim/DOT/modl conversions), §10.1 and §11 ^audit-rest

## Diagnostics

- [x] Fragment Kit releases "Report a problem" (its ^diag-kit) ^diag-ready who:fragmentkit #external done:2026-12-27
  Fragment Kit v0.12.0 is released (2026-12-23) with it
  Finished in Tools-for-pages-with-state-in-URL-fragments as ^diag-kit on 2026-12-23 (tasklines audit --fix)
- [x] "Report a problem": send a diagnostic log through SubEtha ^diagnostics needs:tests who:claude after:diag-ready done:2026-12-23
  Owner decisions 2026-12-22. An app sends a log only when the person agrees: they press "Report a problem", or accept the offer made after an error. They see exactly what will be sent first. Tokens, keys and message contents are always removed. Reports are encrypted on the sender's device; only the topic's owner, and agents the owner gives a read-only key, can read them. Everyone can report, signed in or not. An unpaid user can send 5 reports an hour and 20 a day from one device; a report sent in parts counts once.
  Take it from the pinned Fragment Kit release, set this app's topic in its configuration (none in a fork until its owner sets one), and record this app's own steps and errors. Leave out the scene's source unless the person adds it. Test that reporting works signed out, that planted secrets are removed, and that nothing is sent without agreement. Disclose it where the app says what it sends.
  Claimed with --force: ^diag-ready is external and stays open here, but Fragment Kit v0.12.0 is released
  Fragment Kit v0.12.0's report with this app's steps and errors; docs/problem-reports.md says what is sent. In Chromium: unit 170/170, contracts 84 passed (problem reports ran on desktop and phone), and tests/browser/problem-reports.cjs opens a sealed report sent signed out and finds no source, name, key or address in it. Off until the owner makes a topic (subetha reports init @you/manim-reports) and sets feedback.problemReports in fragment-kit.config.json.
  CI passed on 11c3651 in Chromium, Firefox and WebKit. Its Pages deploy failed because GitHub listed no artifact right after storing it.
  Now on Fragment Kit v0.12.1: an error's message is left out of a report when the open document cannot be read.
- [x] Say in the docs what has not been tried on real hardware: released Safari and Firefox, phones, and offline eviction ^untested-hardware who:claude needs:docs done:2026-12-31
  Owner 2026-12-31 (asked in session): close the small device checks and say in the docs what has not been tried on real hardware. A bug report reopens it.
  Done: Done 2026-12-31; see commit e502518.
