# Manim Online: work

The work list for this repository, in [Tasklines](https://github.com/curtcox/todo/blob/v0.1.0/docs/formats/tasklines.md):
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

## Open work

- [x] Video series: thirteen episodes published on YouTube ^video-series
- [ ] Live production checks: HashBin Publish save and reload, shortening services, deployment behavior ^live-checks needs:ops who:curt
- [ ] Real-browser coverage: Safari and Firefox releases, native phones, offline disconnection and eviction ^browser-coverage needs:ops who:curt

## Ecosystem principles

One task per declared deviation's plan (AGENTS.md, "Deviations"). When a task is done, remove
its deviation from AGENTS.md in the same commit.

- [ ] Limit `?url=` to same-origin gallery paths or require an explicit Load, and steer external sources to CID links ^remote-url
  §5.4, §5.1. A `?url=` link fetches and renders source from any URL on load; the CSP allows `connect-src https:` for it.
- [ ] Generate the CSP in `index.html` and `gallery.html` from `fragment-kit.config.json` ^csp-config
  §3.2.1. It hard-codes `https://ai.hashbin.page` and the content hosts, so a fork must edit HTML.
- [ ] Audit §5.3, §5.5, §6.2, §6.3, §7.1, §7.6 (Manim/DOT/modl conversions), §10.1 and §11 ^audit-rest
