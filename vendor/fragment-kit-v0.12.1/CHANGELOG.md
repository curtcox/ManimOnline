# Changelog

## 0.12.1 — 2026-12-23

- Fixed: when the open document could not be read (an app's `getSnapshot` threw or returned nothing), an error in
  a problem report kept whatever it quoted from that document. The report now leaves the message out and keeps
  only where the error happened. The reader always saw the report before it was sent.
- The feedback panel loads the kit's QR code only when a reader opens the QR sequence or scans one, not at startup.

## 0.12.0 — 2026-12-23

- **Report a problem** sends the app's owner a problem report through SubEtha, signed in or not, after the reader
  has seen exactly what is in it. New setting `feedback.problemReports` (topic, public key and the addresses it is
  for); without it, or at any other address, nothing changes. **Report this problem** beside an error opens it when it
  is on. New `recordStep()` for an app's own steps and the feedback panel's `noteError()`. The page's CSP needs
  `connect-src https://subetha.us`, which `tools/check.mjs` checks. See docs/bug-reports.md.
- One definition per check: plain objects, exact fields, shapes, secure and exact URLs, ids and bounded
  JSON are in `src/core/validate.js`, and every module uses them. Some messages for unknown or missing
  fields are worded differently; error classes and codes are the same.
- Services, AI and library-export formats are declared as shapes and checked by that module. Service and
  AI configuration refuses `null` where a field is optional; leave the field out instead.
- Format names, message types and shared limits are named once (`src/core/formats.js`,
  `src/core/limits.js`, `src/ai/limits.js`).
- Fixed: an exported evaluation report said it came from kit 0.4.3 whatever the version. `createReport`
  now defaults to the running kit's version.
- Fixed: a report edited while **Save to HashBin** was preparing it could be published without the edit.
  The panel now asks to save again. The same went for a library export whose selection changed.
- `src/feedback/on-error.js` is now `src/ui/on-error.js`, and `createBudget` is in `src/core/budget.js`
  (still exported by `src/ai/budget.js`). Imports from the entry points are unchanged. An app that
  imports `src/ui/shell.js` alone gets the default feedback panel only if it also loads
  `src/feedback/panel.js`, as `src/index.js` does.
- The kit's own build checks its structure (`scripts/structure.mjs`): imports follow declared layers,
  nothing is copied, and no file is over the limits on line length, statements per line and file
  size. Consumers' checks are unchanged.

## 0.11.0 — 2026-12-19

- An error that may be a defect is shown with **Report this problem**, which opens the bug report
  with the error, its cause, code and time filled in. Nothing is sent until the reader chooses how.
  The HashBin, library, named document, connection, QR and AI panels do this, and the shell offers
  it for errors nothing caught. New `showFailure`, `reportButton`, `isReportable`,
  `describeError`, `watchUncaught` and the feedback panel's `reportError()`; see
  [docs/bug-reports.md](docs/bug-reports.md).
- Errors from `HashBinStore.publish` keep their `cause`; ones the reader chose or the message
  explains have `expected: true`, as do results of `published()`.

## 0.10.0 — 2026-12-19

- Named documents, opt-in (`src/named/index.js`): `createNamedDocuments` and `createNamedPanel`
  save and load a document under a HashBin name from any device, and share it with other accounts
  by invitation. A save never overwrites a version unseen: changes that do not clash are combined
  and reported, and for changes that do the person chooses.
- `mergeText`, `mergeDocuments` and `textChanges`: a three-way merge for line-based documents.
- `#n1.<name>` links: `createUrlState({named: true})` returns `kind: 'named'`; off by default.
  New `namedLink`, `documentName`, `parseNamedFragment`.
- `services.hashbin` takes the action `aliases:share`. New `aliases.get`, `invite`, `join`,
  `removeMember` and `remove`; `aliases.point` takes `{expected}`; `aliases.list` has `joined`.
  `aliases.point` now rejects with `invalid_response` instead of resolving null for an unreadable
  answer. HTTP 410 is code `gone`.
- `createConnectPanel` takes `onError` and `paidNote` (what the consent says about paid actions),
  and returns `open()`.

## 0.9.0 — 2026-12-15

- `createDbaFrame` takes `release` (the exact frame release to accept), `validateConnection` (the
  page's own check of the whole approval), `strict` (a message outside the protocol closes the
  connection) and `maxResponse`. All are off by default. `services.dba.frame` accepts DBA frame
  1.6, exported as `RECONNECT_DBA_FRAME`; the default stays 1.2.
- The DBA frame client's `disconnect()` tells the frame to abort each request in flight, and
  `destroy()` during the handshake ends it at once. `QrScanner` stops a camera stream once.
- "Open with…" chooser: `createOpenWithDialog` and `openWithChoices` offer the configured
  registry's apps that take the current document, say what is sent and what stays, and open a
  `run=0` `#v1.` copy in a new tab on click. `build` takes `legacy: false`. The demo lists itself
  at its other loopback address during development.
- Services error messages and panel text name the configured DBA frame host and service hosts
  instead of devicebasedauth.org, cronly.org, subetha.us, hashbin.org and notjustme.us. New
  `services.hosts`, `hostText` and `serviceHosts`; `frameError(code, host)` and
  `paidAction({hosts})` take the host. Specs that matched the old text against a fake frame now
  expect its host.
- `256t-app.json` capability manifests and registries (spec/256t-app.md): `createAppRegistry`,
  `fetchAppManifest`, `loadAppRegistry` and the checks underneath. New config field
  `apps: {registry}`, checked by `createConfig`; the default `KIT_APP_REGISTRY` is empty.
- `#r1.` return-URL callbacks (spec/r1-callbacks.md): `createCallbacks` for the asking app
  (`request`, `accept`, `cancel`), `takeCallbackRequest` and `callbackResponse` for the answering
  app, and the checks underneath. `parse` returns `kind: 'callback'` for `#r1.` links, so an
  app that does not handle that kind now sees a new intent instead of a percent-encoded document;
  `scrub` removes `return` and `verb` as well as `state`. `#hashbin_publish=` is unchanged.
- `tools/vendor-sync.mjs` takes `--repo owner/name` for the release repository it downloads from
  and checks `--published` against, and `kit-check.yml` takes a `release-repository` input, both
  defaulting to this repository, so a fork of the kit can serve its own releases. New exports
  `releaseUrl` and `DEFAULT_RELEASE_REPO`.
- Before a HashBin save is approved, the HashBin, feedback and library panels say that anyone
  with the link or CID can read what is saved (for a report: with any document, logs, environment
  details and screenshots) and name the configured hosts instead of hashbin.org and 256t.us.
  New `HashBinStore.hosts`.
- AI model manifests (`ai.loadModel`) and evaluation reports opened in `createCompareModels` use
  the app's configured allowed hosts and content base. New export `contentOptions(config)`;
  `createCompareModels` takes an optional `config`.
- Self-hosted shared services: `services.dba.frame` accepts another DBA instance's frame (any
  exact HTTPS URL; devicebasedauth.org URLs must still be listed releases), and `cronly`,
  `subetha`, `hashbin` and `notjustme` take an optional exact `origin`, whose host is the DBA
  audience. Grants, manifests, requests, consent, link and deposit pages, cronly hook URLs and
  notjustme hand-offs use the configured origins; the validated config adds `origin`/`audience`
  per service and `sites`. `p2pmfa.origin` and the push worker's `ackOrigin` do the same for
  P2PMFA and subetha acks. New exports: `serviceSite`, `linkPage`, `depositPage`.
- `hashbin: {serviceBase, contentBase}` app config points an app at another HashBin instance and
  256t content origin (defaults: hashbin.org, 256t.us). The configured hosts replace hashbin.org
  and 256t.us in `config.allowedHosts`; `HashBinStore` resolves names, recognizes links, loads
  and configures the SDK with them, and library and report loads use the content base.
  New exports: `validateHashbinConfig`, `HASHBIN_SERVICE_BASE`, `HASHBIN_CONTENT_BASE`;
  `loadContent` takes `{contentBase}` and `alias` takes `{contentHost}`.
- Feedback report links name the configured content base: the panel and Report Viewer pass
  `config.hashbin.contentBase`, and `report256tUrl`, `formatReportMarkdown` and the other export
  helpers take `{contentBase}` (default 256t.us).
- Under `prefers-reduced-motion`, `kit.css` turns transitions off (`transition: none`) instead of
  shortening them to .01ms. The short duration started a transition on every style change of every
  element, because `transition-property` defaults to `all`; Linux WebKit could leave those running
  for seconds, keeping newly shown content (such as map popups) at `visibility: hidden`.
  `transitionend` no longer fires under reduced motion. A contract test,
  `testing/contract/reduced-motion.spec.js`, checks that no transition starts.

## 0.8.1 — 2026-12-08

- `selfHostedSource` (and so `loadContent`) treats a relative `selfHosted` URL with no page to
  resolve it against (Node, unit tests) as no self-hosted copies, and loads from 256t.us,
  instead of throwing `Invalid URL`. Non-HTTP(S) URLs still throw.

## 0.8.0 — 2026-12-08

- Self-hosted 256t content: `selfHosted` app config (`{manifestUrl}` or `{baseUrl, cids}`) makes
  `loadContent`, `HashBinStore.load`, library imports and report loads read listed CIDs from the
  app's own `256t/` copies first and fall back to 256t.us when a copy is missing, unreachable or
  does not match its CID. New exports: `loadContent`, `selfHostedSource`,
  `parseSelfHostedManifest`, `validateSelfHostedConfig`, `SELF_HOSTED_FORMAT`.
- `tools/self-host-256t.mjs` adds, syncs and checks the directory; `check.mjs --config` verifies
  a relative self-hosted directory offline.
- HashBin SDK v0.7.0 (self-hosted fallback) is vendored and is the `HashBinStore` default;
  `selfHosted` is passed to its client. v0.4.0 and v0.6.0 stay vendored unchanged.

## 0.7.0 — 2026-12-07

0.7.0 is the first published release after 0.5.0 and includes everything listed under 0.6.0
below, plus Slice C (`todo/p2pmfa_notjustme_plan.md`) and the Firefox services fixes.

- Services: cronly one-time runs (`cronly.once.schedule|list|get|cancel`), live on cronly since
  2026-12-06. The quote carries `executionCost`; scheduling sends the quote's definition hash and
  execution limit with an idempotency key. The fake cronly serves them.
- Services: subetha `topics:setup` (`subetha.policy(name)`, `subetha.setPolicy(name, fields)`) lets an
  app create its topics and set public reading, retention, caps and rate limits without a console
  step. Needs subetha branch `claude/dba-topic-policy` deployed and `subetha:topics:setup` in
  devicebasedauth.org's catalog; neither is live yet. The fake subetha serves it.

- Services: approving on devicebasedauth.org no longer reads as "Connection was declined" in
  Firefox. The frame's own `hide` closed the kit dialog, and Firefox delivered the queued
  `close` event before the frame's `connected`; only a close the person makes now declines.
- Services: the devicebasedauth.org frame is embedded with `referrerpolicy="origin"` instead of
  `no-referrer`. Firefox 157 masked `location.ancestorOrigins` to `"null"` under `no-referrer`,
  and the frame refuses that, so services could not connect in Firefox.
- Services: paid calls a devicebasedauth.org gate holds (a P2PMFA circle or a vault procedure)
  become pending operations with frame release 1.4 (DBA B20 FK1: `durable: true` requests,
  `pending`, `gate_status`, `resume`, `cancel_gate`; at most 8 per origin, then calls wait as
  before). Pending states are `waiting`, `ready`, `done`, `denied`, `expired`, `cancelled` and
  `uncertain` (the draft's `vetoed` and the frame state `used` are gone); a resume the gate
  has not allowed fails `gate_pending` and stays open (`gate_not_ready` is gone).
  `services.dba.frame` may be `DURABLE_DBA_FRAME` (`/frame/v1.4/`), opt-in until DBA deploys it;
  the default stays `/frame/v1.2/`. `services.pending` lists,
  refreshes, resumes (from a click, with the original arguments, checked against a stored
  digest, sent once with the original idempotency key) and cancels them. Only ids and digests
  are stored; the confirmed price stays reserved until it is sent or released. Older frames
  behave as before. The connect panel shows "Waiting for approval".
- Services: `services.notjustme` (actions `['request']` only; `reveal` refused; `secrets`, 1–8 ids,
  required: the DBA grant always names them as `secret:<id>` resources). Apps open
  drills under a secret's procedure (nothing is released; the kit sends only the public half of
  a fresh P-256 key), get, list, cancel and watch requests, and open notjustme.us to approve.
  Such apps connect with plain DBA grants (manifests name only DBA's sibling sites), so DBA
  keeps no combined monthly limit for them; the consent dialog says so. New
  `createRequestsPanel`. Tested against a fake vault only; live use needs notjustme.us K1–K3.
- URL state reads P2PMFA signed links, `#<CID>~P2PMFA-LINK1.<token>` and
  `#v1.<payload>~P2PMFA-LINK1.<token>`: `parse` adds `signature: {scheme, token}`; a malformed
  token after those forms fails visibly; `~` elsewhere stays text. Nothing writes signed links
  yet (`build`/`link` with `signature` throw). Readers before this version misread such links.
- P2PMFA handoffs: `config.p2pmfa: {check, signedLinks}` and `createP2pmfaHandoffs` open
  `https://app.p2pmfa.org` routes (`#/check`, `#/verify-link`, `#/sign-link`) from a click with
  only a CID and a token; `createP2pmfaNotice` shows a signed link's notice and the buttons. The
  kit verifies nothing. `#/check` exists in P2PMFA (FK1, not deployed); the link routes need FK2.
- Budget ledger: `reserve(cost, {id:true})` and `adjust(id, cost)`; ledgers without ids load.

## 0.6.0 — tagged, never published

Tag `v0.6.0` (`536d063`) exists, but its release workflow failed: two Firefox services
contracts failed in CI, so no release assets were published. Use 0.7.0, which contains it.


- Services follow devicebasedauth.org frame release 1.2 (`/frame/v1.2/`, now the default;
  v1.1 stays accepted): its shared-host list, exact micro-dollar budgets, credential-form
  grants, epoch-second expiry, one-chunk buffered bodies up to 4 MiB, requests while a gate
  is pending, and `revoked` on forget. Per-site `budget.month` shares. A site the owner did
  not approve fails before sending (`not_granted`).
- cronly follows cronly main: `items` job lists with runtime state, the documented run
  `result`, cursor paging, `actions.get`, integer µ$ budgets, idempotent paid calls and
  stricter action checks. New `triggers.list/create/revoke` (URL and secret shown once).
- subetha follows subetha main: priority and tags on send and as subscription filters,
  read by `?id=`, `ack` with `via`, encrypted messages shown without text, topics that do
  not exist yet joined once they do, and one-request Web Push registration. Push quotes
  read the public price table.
- **Contract change:** `sw-push.js` now acknowledges a delivered notification on click with
  one credential-free `no-cors` POST, only to subetha's exact
  `https://subetha.us/v1/hooks/webpush/ack` URL for that topic and id.
- Balances: `services.balances()` (free, last reported) and `services.balance(service)`
  (metered DBA account summary, needs `account:read`, which needs `wholeAccount`). A 402
  is `payment_required` with each site's fixed deposit page.
- HashBin through devicebasedauth.org (`services.hashbin`): uploads up to 1 MiB quoted from
  HashBin's calculator and capped by `max_cost_cents`, with the CID verified locally, and
  personal aliases (list, resolve, create, repoint). HashBin grants are account-wide.
- `HashBinStore` loads the vendored HashBin SDK v0.6.0 by default (v0.4.0 stays vendored).
  `@name` and `https://256t.us/@name` links resolve to a CID that is then loaded, verified
  and linked; new `alias(input)`.

- Modern service connections use DBA frame v1.1 composite app manifests with exact origins,
  per-site budgets and one combined monthly limit. The owner selects paid daily/hourly checks
  on DBA. Explicit legacy frame v1 URLs keep their grants-only behavior without fallback.
  `services.purpose`, `servicesManifest` and `describe().manifest` expose the consent data.

- Add `src/connect/`, a separate opt-in entry point for cronly and subetha
  through the devicebasedauth.org frame (protocol v1): `createServices`,
  `validateServicesConfig`, per-app namespaces checked before sending,
  quote-then-confirm paid calls that reserve the budget first, bounded
  text-only results and messages, Web Push enable/disable, and Connect, Jobs
  and Messages panels (`src/connect/ui/connect.css`). Credentials never reach
  the app origin. Unreleased: live use needs devicebasedauth.org's frame and
  cronly/subetha changes (services plan A1–A3).
- Add opt-in `src/offline/sw-push.js` for text-only push notifications.
- `createBudget` accepts `key` and `label` so services keep their own ledger.
- The demo shows an optional Services panel on the loopback deployment only,
  against a fake frame on `http://127.0.0.1:8001` (`npm run serve:fake-dba`).

## 0.5.0 — 2026-11-19

- Add a local library of named documents with explicit-save history, stored in a
  prefixed IndexedDB database (`openLibrary`, `indexedDBBackend`, `memoryBackend`).
  Names and descriptions stay in this browser.
- Add `createLibraryPanel`: Save/Save as…, a library browser with history,
  details editing, recently-opened loads, export (file or HashBin, three forms)
  and import (preview with per-entry decisions) dialogs and bound-entry status.
- Add detached HashBin publish kinds `library`/`revision` so catalogs and
  stored revisions publish byte-exact content verified against prepared CIDs.
- Export and import the library as a CID-verified `fragment-kit-library`
  catalog; `envelope.parse` rejects catalog payloads so export links cannot
  open as document source.

## 0.4.4 — 2026-11-13

- Vendor the deployed HashBin SDK v0.6.0 as a separate immutable module for
  opt-in opaque DOM sandboxes; preserve the v0.4.0 SDK and Publish default.
- Check its upstream SRI and optional consumer DOM bootstrap CSP hash.
- Regenerate the development demo at the new runtime pin.
- Workflow `test.yml@v4` independently adds monorepo working-directory support;
  workflow tags and runtime release versions remain separate.

## 0.4.3 — 2026-11-08

- Keep the AI-host iframe visible above consumer dialogs even when the shared
  empty-element style is applied. Test the full credential flow with real kit CSS.

## 0.4.2 — 2026-11-08

- Open the AI-host frame in its own accessible connection dialog, above settings
  and consumer drawers. Host sign-in controls remain usable while settings is open.
- Cover the complete settings-to-host-popup credential flow in browser contracts.

## 0.4.1 — 2026-11-08

* Optional engine-free vendor pins retain the published manifest and verify every required file; static checks reject local browser routes without an engine.
* Validate numeric report metrics and privacy/source flags, reject probability metrics from emulated decisions, and label imported reports as self-reported.

## 0.4.0 — 2026-11-08

* Opt-in AI entry point with paste handoff, memory-only direct credentials, hosted provider drivers, typed decisions, conservative spending caps and gateway clients.
* Reviewed, validated changes with stale-edit rebasing, cancellation, undo and one history entry per acceptance.
* Local evaluation suites with checked references, resumable results, Wilson intervals, blind comparison, private saved cases and data-only report export.
* CID-verified model manifests and resumable shards, a pinned wllama engine with worker/network isolation, and static AI-host staging with exact-origin consent.
* Fragment Notes Ask, settings, sample search and comparison surfaces, including 360px layouts. No consumer upgrade, host deployment or release is asserted by this entry.

## 0.3.5

* Compact shared chrome and an adapter for existing application action/status bars.
* Explicit light/dark control colors, denser More menus and an always-visible dialog close control.
* Keep concise primary run/error feedback visible on phones while details live in More.
* Optional desktop workspace tabs with single-panel and split views.

## 0.3.4 — 2026-11-04

* Let consumer contract adapters provide valid source fixtures for structured
  formats such as Apptron txtar, while retaining identity, drafts, Publish,
  QR, sharing and history assertions against the actual document validator.
* Existing adapters use the unchanged plain-text fixtures by default.

## 0.3.3 — 2026-11-04

* Verify Publish redirects against the bounded original transaction bytes and
  compare normalized documents, preserving pre-kit envelope ordering and CIDs.
* Reject snapshots that differ from their saved content; preserve approved and
  cancelled return snapshots through the actual immutable SDK.

## 0.3.2 — 2026-11-04

* Match offline repair's polling deadline to the bounded 60-second acceptance
  window for large, verified consumer precaches on CI runners.

## 0.3.1 — 2026-11-04

* Contract tests scope QR actions to their dialog and allow large consumer
  precaches enough time for verified install and repair.

## 0.3.0 — 2026-11-04

* Offline: bounded download concurrency, consumer cache-preservation hooks,
  app-owned manifest metadata and CommonJS-compatible generated manifests.
* R migration keeps optional package caches separate from app readiness.

## 0.2.0 — 2026-11-04

* Consumer migration: adapter hooks for Ace/editor assertions, legacy link writers,
  URL expectations and offline corruption targets in the shared browser contracts.
* URL writers can retain the consumer's existing format while v1 readers roll out.
* Demo regeneration follows the package version instead of overwriting v0.1.0.

## 0.1.0 — 2026-11-04

* Baseline: pinned source commits, legacy document bytes, decoded documents,
  URL cases, discovered documentation links and storage/cache evidence for ten apps.
* Core: native ES modules, bounded codecs, envelope adapters, verified CIDs,
  canonical fragment links, legacy readers, prefixed storage and revision scheduling.
* HashBin: pinned SDK with upstream SRI, bounded streaming loads, synchronous
  Publish, snapshot callbacks, cancellation messages and stale-load guards.
* QR: Nayuki generation, SVG/PNG downloads, jsQR 1.4.0 fallback, camera/image/
  paste/drop scanning and app/path-aware acceptance policy.
* Drafts/sharing: extracted LocalDrafts and ShareClient with original error messages,
  snapshot share dialog and explicit draft recovery.
* Offline: hash-verified precache, staging before repair, app-scoped cleanup,
  update/status controls and generated manifests.
* Shell/gallery: theme tokens, keyboard-accessible mobile tabs, safe areas,
  Docs/Gallery/GitHub links, gallery filters and fingerprinted covers.
* Tooling: immutable vendor sync, integrity checks, package/release artifacts,
  reusable Actions, Playwright contracts, documentation and a pinned reference app.

Publishing, release tags, deployments and consumer migration status are recorded
separately in docs/implementation-status.md. This entry does not assert remote completion.
