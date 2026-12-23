# Runtime contracts

Fragment Kit runs as native ES modules, without a build step. Import
`vendor/fragment-kit-v0.4.0/src/index.js`; include `src/ui/kit.css` separately.
Node 22.12+ can also `require()` these modules. Execution engines, editor setup,
document validation and sandbox isolation remain application responsibilities.

## URL identity

`createUrlState({config, type})` exposes `parse`, `build`, `write`, `cancel`,
`scrub`, `link`, `commit`, and `documents`. `parse(href)` returns an intent with `kind`,
`run`, `view`, `settings` and a `doc`, `cid`, `id` or callback `hash` as applicable.
Invalid explicit URLs throw: consumers display the error and keep the current
document. They must not silently open defaults or drafts.

Precedence: publish callback (`#hashbin_publish=`, then `#r1.`, which parses as `kind: 'callback'`
with `hash` and the checked `callback` payload), CID, versioned fragment, registered legacy fragment,
`src=`/`h1=`, percent-encoded source/document, `doc` query, `compressed` query,
example, default. A consumer resolves examples and then replaces the URL with
`build(doc).href`. `write` debounces `history.replaceState` for 300 ms; call
`cancel` before navigation. Loads and edits must share a consumer revision guard.

Consumers still deploying readers across the fleet pass `legacyWriter(doc,
{url,run,view,compress,documents})` to `createUrlState`. It returns the app's
existing share URL and must include all state and presentation flags. Remove it
only after every consumer has shipped v1 read support for at least a minor release.
The URL passed to this hook has stale source/settings removed.

New links use `#v1.<lz-string URI payload>`. The payload is a version-1
`hashbin-diagram` envelope, or a JSON string containing source if `type.isDefault(doc)` guarantees
all other fields are defaults. Small `run=0` and `view` flags remain in the query.
`build` returns `{href, plain, qrCandidate, long, fallback}`. `scrub` removes old
source/example/OAuth parameters and declared settings, preserving unrelated
query parameters. Passing `{run:false, view, url}` controls presentation/base.
Unreleased on `main` (planned 0.7.0): parse reads an optional P2PMFA signature after CID and `v1.` fragments; see
"Signed links" under Services, Slice C.

## Return-URL callbacks (`#r1.`)

Unreleased on `main` (spec/r1-callbacks.md, PRINCIPLES.md §7.8). App A asks:
`const callbacks = createCallbacks({config})`, then `callbacks.request(targetUrl, {verb, returnUrl})`
returns `{href, state}` to navigate to. It records the pending request (origin, verb, expiry, at
most one hour) in the app-prefixed `sessionStorage` key `r1:<state>`; `returnUrl` defaults to the
current page and never carries its fragment. When `parse` returns `kind: 'callback'`,
`callbacks.accept(intent.hash)` checks the request and uses it up (even when a check fails), and
returns `{from, verb, result}` or throws a `CallbackError` whose `code` is the spec's
(`state_mismatch`, `from_mismatch`, `verb_mismatch`, `expired`, or a parse code). The consumer
removes the fragment, validates `result.ok` with its own validators and applies it only by user
action; on an error the current document stays.

App B answers: `takeCallbackRequest()` reads `return`, `state` and `verb` and removes them with
`history.replaceState` before anything else, returning `{return, state, verb, origin}` or null (an
invalid request is removed, then thrown). From a user action, `callbackResponse(request, {from,
result, verb, allowedOrigins, approved})` returns the URL to navigate to; it refuses a return origin
not in `allowedOrigins` unless `approved` after showing `request.origin`. `result` is exactly one of
`{ok}`, `{cancelled: true}` or `{error: {code, message}}`; over 12,288 bytes of JSON throws `size`
(return a CID). `parseCallbackRequest`, `parseCallbackFragment`, `buildCallbackFragment` and
`checkCallbackPayload` are the underlying checks. `scrub` removes `return`, `state` and `verb`.

## App capability manifests (`256t-app.json`)

Unreleased on `main` (spec/256t-app.md, PRINCIPLES.md §7.9). Data only: nothing here loads or
runs code. `config.apps.registry` is the registry choosers use; `createConfig` checks it, and
without one it is `KIT_APP_REGISTRY`, which is empty until apps serve manifests. A fork or
deployment configures its own, or loads one pinned by CID with `loadAppRegistry(cid,
contentOptions(config))` (verified, at most 1 MiB).

`createAppRegistry({config})` gives `list()`, `get(baseUrl)`, `find({type, version, media,
bytes, operation, verb})`, `check(baseUrl)` and `accept(manifest)`. `check` fetches the manifest
of an app whose address the user chose (never one from a document or link) with
`fetchAppManifest`: `<base>.well-known/256t-app.json`, no redirects or credentials, 64 KiB
checked before parsing, and the manifest must describe that address. It returns `{fetched,
listed, changed}`; the registry's copy stays in use until the user accepts the change with
`accept` (for this session) or the registry is updated. `checkAppManifest`,
`parseAppManifest`, `checkAppRegistry`, `parseAppRegistry`, `appBaseUrl` and `appManifestUrl`
are the checks underneath; failures throw `AppManifestError` with the spec vectors' `code`.
`createOpenWithDialog({config, urlState, type, getSnapshot})` is the "Open with…" chooser
(spec T4). It lists registry apps whose `documents` take this type at version 1 and this size and
that open `v1`, leaving out this app's own addresses. For each it names the app and its address,
says the whole document is sent in the link's fragment, what stays here (this app's settings,
drafts, library and history) and that it opens without running. A click opens
`<origin><path>?run=0#v1.…` in a new tab with no opener or referrer; `build(doc, {legacy: false})`
writes that `#v1.` link even for apps with a `legacyWriter`. `openWithChoices` returns the same
data without a dialog. Nothing is fetched.

## DocumentType

Provide `type`, `normalize(value)`, `isDefault(value)`, `settingsKeys`, `fileName`
and `contentType`. `normalize` must preserve and validate every app-owned field
and return a document with text `src`. `format`, `version` and `type` are envelope
metadata; place language/format choices within your app-specific object.

Optional `parseLegacy(text)` handles old schemas. `legacyEnvelopeTypes` explicitly
lists legacy `format:type` pairs that overlap the shared envelope (for example
`hashbin-diagram:graphviz`). Unknown types and versions are rejected otherwise.
`legacyReaders` on `createUrlState` are functions `(URL, {documents,decompress,
settings}) => doc | null`; use them for Sheets project snapshots or Manim's
`modlpos` query. Query settings are returned separately; the adapter or consumer
decides how they affect a document. Do not copy wire-test adapters into production:
they intentionally do not contain consumer validation.

All decoded text and envelope serialization default to 5 MiB of UTF-8. The
bounded decoder stops before unbounded expansion; stream reads enforce byte
limits before collecting the response. CID loads verify the six-byte size prefix
and inline bytes (up to 64 bytes) or SHA-512 digest.

## HashBin

Construct `new HashBinStore({config,type})`. `init()` loads the vendored SDK
(v0.6.0 by default; v0.4.0 stays vendored for an explicit `loadSDK`);
an empty client ID disables saving with “HashBin saving needs a registered client
ID.” Never invent a client ID. Transactions use app-prefixed session storage;
credential persistence is disabled. Token APIs are not part of the kit contract.
An explicitly supplied `legacyStorage` is used solely by `retireLegacyTokens()`
to revoke old credentials before removing them.

Prepare a snapshot and call `init()` before the approval button is enabled.
Inside the subsequent click, call `publish(payload,snapshot)` synchronously.
Do not await anything before that call. The SDK opens its popup in that stack;
blocked popups use its redirect/file handoff. A verified CID is recorded only
when the editor fingerprint still matches the saved snapshot. Redirect callbacks
return the snapshot on cancellation as well as success. Original transaction bytes are bounded before decoding and verified against the returned CID; normalized document equality permits older envelope JSON key ordering while rejecting substituted snapshots.

Before a save is approved, the panel says that anyone with the saved link or its CID can read
it, names the host that serves it and the host where it is approved (`store.hosts`, from the
configured bases); the feedback panel says the same of a report and what it holds, and the
library's export does of an export (PRINCIPLES.md §10.1).

`HashBinPanel` supplies these controls. Its options are `store`, `urlState`,
`getSnapshot`, `getFingerprint`, `onLoad`, `onSaved`, `container`. Call
`cancelLoad()` on edits/navigation. Explicit loads must never ask to replace a
draft. `published(hash)` handles the redirect restoration.

HashBin names (`@name`, `https://256t.us/@name`, `https://256t.us/a/@name`; `alias(input,
{contentHost})` returns the lowercase name or null) are mutable. `store.resolve(input)` returns the CID for a
CID, saved link or name; a name is resolved anonymously at
`https://hashbin.org/api/aliases/<name>/resolve` (or the configured service base; credentials omitted, response bounded to
4 KiB), so only global names resolve there. The panel then loads, verifies and links the
document by that CID, never by the name. Expired (410), suspended (451) and unknown names fail
visibly.

### HashBin instance and content origin

`hashbin` in the app config names the HashBin instance and the 256t content origin:
`"hashbin": {"serviceBase": "https://bin.example/", "contentBase": "https://content.example/"}`.
Each is optional and defaults to `https://hashbin.org/` and `https://256t.us/`; each must be an
HTTPS origin with no port, path, query or fragment (`validateHashbinConfig`), and any other
field throws. `createConfig` always sets a frozen `config.hashbin` with both bases, and
`config.allowedHosts` holds their hosts in place of hashbin.org and 256t.us, so saved links
parse only on the configured content origin. `HashBinStore` resolves names at
`<serviceBase>api/aliases/<name>/resolve`, recognizes `<contentBase>@name` links, loads from
`<contentBase><cid>` and passes both bases to the SDK (`baseUrl`, `contentBaseUrl`); library
and report loads use the content base too, as do AI model manifests (`ai.loadModel`) and evaluation
reports opened in `createCompareModels`. `contentOptions(config)` gives `{allowedHosts, contentBase,
selfHosted}` from an app config for `loadContent`, `loadSuite`, `loadReport` and `loadManifest`. `loadContent` takes `{contentBase}` (default
256t.us). `retireLegacyTokens()` still revokes at hashbin.org, where those tokens came from.
The feedback panel and Report Viewer build report links on the content base: `report256tUrl`,
`formatReportMarkdown`, `formatReportHtml`, `githubIssueUrl`, `mailtoUrl`, the Subetha, share,
clipboard, Gist and webhook helpers and `buildReportZip` take `{contentBase}` (default 256t.us).
There is no fallback between
providers: an app that configures its own instance never reaches hashbin.org or 256t.us
through the store.

### Self-hosted 256t content

Since 0.8.0 an app can serve its own copies of the 256t content it depends on (its gallery's
CIDs) so they stay available when HashBin is not. Put each file at `256t/<cid>`, list the CIDs
in `256t/index.json` (`{"format":"256t-self-hosted/v1","cids":[…]}`, the HashBin SDK v0.7.0
format) and add `"selfHosted": {"manifestUrl": "256t/index.json"}` to the app config
(`{baseUrl, cids}` is also accepted; relative URLs resolve against the page).
`loadContent(cid, {selfHosted})`, `HashBinStore.load`, library and report loads then try a
listed CID's copy first (`credentials: 'same-origin'`, bounded to the CID's length) and fall
back to 256t.us on a missing, unreachable or mismatched copy. Unlisted CIDs never touch the
copy directory. The manifest is read at most once per page (bounded to 1 MiB, strictly
validated); an unreadable one lists nothing and is fetched again on the next load. A copy can
never change what a CID means: both paths verify the bytes. `tools/self-host-256t.mjs`
maintains the directory, and `check.mjs --config` verifies it offline.

## QR and sharing

`encodeQr(text)` retains the upstream default behavior; optional `{version:1..40,
ecc:'L'|'M'|'Q'|'H'}` supports conformance tests. `qrSvg`, `qrPng`, `qrNotes`
export images/guidance. Dense codes (>20) and oversized links offer HashBin.

`QrScanner.fromCamera(video,{onResult,onError,signal,continuous?})` asks for camera
permission only when called, throttles to roughly 8 fps, and stops tracks on
success/abort (`continuous:true` keeps scanning unique frames until `onResult`
returns `true` or `signal` aborts). `fromImage(blob)` decodes upload/paste/drop
input. Native BarcodeDetector is used when supported; jsQR is the offline fallback.
Decoded same-app origin **and path** loads in place; sibling links require an
explicit “Open in …” action; `FKQR1:` frames return `{kind:'qr-frame',frame}`;
other data is displayed as text with copy. Arbitrary scanned URLs never auto-navigate.

`encodeQrSequence(input,{preset,maxChunkChars,ecc,compress,maxBytes})` encodes
bounded text or bytes into CID-verified `FKQR1:<cid>:<index>/<total>:<z|u>:<chunk>`
frames (`easy`, `balanced`, `dense` presets, max 500 frames) using bounded
`deflate-raw` compression when smaller. `parseQrFrame` parses individual frames;
`createQrSequenceReceiver({maxBytes})` reassembles frames in any order, bounds
encoded and inflated bytes before decoding, and verifies `cid` on `assemble()`.
`createQrSequencePlayer` renders an animated/steppable player with FPS, density,
and SVG/PNG frame export that starts paused under `prefers-reduced-motion`.

`ShareClient` is the original is.gd-via-AllOrigins client, including its messages,
deadline, cancellation and original-link fallback. `createShareDialog` snapshots
on open and includes copy, shorten, run-on-open and HashBin actions.

## Drafts, storage and rendering

`createStorage({prefix,storage?,kind?})` adds `prefix:` to every key. Reads fail
to null; writes surface quota/permission failures. Pass this facade and a relative
key to `LocalDrafts`, or use the old raw-storage/prefixed-key contract. Do not
double-prefix existing keys during migration. `opened()` marks an explicit URL
load. `save(value,true)` records an edit and keeps prior drafts; `attempt` reports
storage failures. Draft recovery is always an explicit user action.

`RenderScheduler` accepts the template `{detect,render,detectionDelay,renderDelay}`
or asynchronous `{render,onResult,onStatus,delay}` contract. Every edit cancels
timers, increments a revision and aborts prior work. Consumer engines still need
their own worker termination/deadline rules.

## Local library

`await openLibrary({config,type,backend?,describe?,now?,id?,channel?,fetchSource?})`
keeps named documents and their explicit-save history in IndexedDB
`<storagePrefix>:library` and broadcasts changes on a same-named
BroadcastChannel. When IndexedDB is missing or cannot open it throws
`unavailable`: surface the error and keep drafts working; there is no
localStorage fallback. Node tests pass `memoryBackend()`. Consumers own
`describe(doc) => text` previews (default `doc.src`).

`saveAs({doc,name?,description?})` creates an entry with its first revision;
`save({doc,entry,expectedHead?,parent?})` appends one, is a no-op on identical
content, and throws `conflict` when `expectedHead` moved (the consumer offers
Save anyway or Save as). `entries`, `entry`, `history`, `load` (also returns
the stored `text` for byte-exact publishes), `update` (name/description, no
new revision), `remove`, `removeRevision`, `usage`, `persist`, `subscribe` and
`close` round out the data API. Names are optional, NFC-normalized and unique
case-insensitively per app; autogenerated names derive from the first nonempty
preview line. Names and descriptions never enter URLs, drafts, share links,
QR codes, AI prompts, logs or reports.

Every revision `cid` is `computeCID` of its serialized envelope — the identity
HashBin returns — so publication state is a CID comparison through
`publishedAt`/`markPublished`. Blobs deduplicate by CID, verify on every read
and are collected when unreferenced. `record(doc,{kind,cid})` logs explicit
URL/CID opens into a capped, clearable `recent` list; `match` reports when
loaded content equals a saved revision. Neither may block or delay a load.

`load(revisionId)` resolves referenced revisions through `loadContent` when
their bytes were published but are absent locally; `fetchMissing` downloads
them all. `exportCatalog({mode,entries?,omitUnpublished?})` builds a bounded
`fragment-kit-library` catalog (`self-contained`, `compact` or `references`),
fails visibly with a per-document breakdown when oversize and lists
unpublished revisions for reference-only exports. `previewImport` strictly
validates the catalog — fields, version, adapter `type`, counts, cycles,
CID-verified blobs — and classifies each entry `new`, `same` or `conflict`;
`commitImport` applies per-entry decisions (`import`, `skip`, `merge-local`,
`merge-imported`, `copy`) in one transaction. `envelope.parse` rejects catalog
payloads so an export link can never open as document source.

`createLibraryPanel({library,store?,urlState,getSnapshot,getFingerprint?,
onLoad,shell?,container?,drafts?,maxBytes?,fetchSource?})` supplies the
controls: Save, Save as…, the library browser, export and import dialogs and
the bound-entry status. The consumer calls `changed()` on edits,
`cancelLoad()` on navigation and `opened(doc,{kind,source})` after explicit
loads (`{record:false}` for draft/example restores); loading a past revision
is explicit, uses the consumer's `onLoad` revision guard and replaces the URL
with `urlState.build(doc)`. Detached publishes arm a second click so the SDK
popup stays inside a user gesture; pass `HashBinPanel`'s `onDetached` result
to `panel.published(result)`. With an empty `store.clientId` the panel offers
file export only.

## Offline and UI

Generate `offline-assets.js` from an app allowlist with
`node …/tools/offline-assets.mjs --config offline.config.json`. The config needs
`prefix`, `files`, optional pinned `remote` URLs and `cdnFallbacks`. The worker is:

```js
importScripts('offline-assets.js', 'vendor/fragment-kit-v0.4.0/src/offline/sw-core.js');
```

The manifest must load first. Atomic staging downloads and verifies every file
before committing. Every cached response is verified on read. Status counts only
the manifest; app package/voice caches remain separate. Optional
`self.FragmentKitOfflineConfig = {extraCaches,preserveCache,downloadConcurrency,cdnFallbacks,onMessage}` can preserve
extra named caches and handle app messages. `preserveCache(name)` can retain app-owned cache families. Downloads use at most six concurrent requests by default; `downloadConcurrency` accepts 1–16. Manifest config `metadata` carries consumer fields and cannot override reserved kit fields. Metadata participates in the content version, and generated manifests also support Node CommonJS readers. Every cache name must be prefixed.
`OfflineClient` exposes `init`, `status`, `repair`, `update`, `activateUpdate`.
The app decides when a waiting worker activates and when to reload.

`createShell` renders minimal idle chrome by default (`chrome: 'minimal' | 'pill' | 'expanded'`): a single non-wrapping slim top bar containing the brand, optional `primary: true` actions, a transient primary status summary, a Minimize (`▴`) button and `More`. Secondary actions, library controls (`createLibraryPanel`), resource links and detailed status live inside `More` at every width so the workspace stays unobstructed. Clicking Minimize (or setting `chrome: 'pill'`) collapses the header into a single floating corner `More` pill consuming zero layout height, persisted in prefixed storage (`<storagePrefix>:fk-chrome`); opening `More` offers "Show top bar" to restore it. Mark a consumer message with `data-fk-primary-status`; legacy `#status` is also recognized. `compactShell({header,toolbar,status,config?,feedback?,chrome?})` applies this minimal collapsible layout and default feedback mounting to existing consumer bars without replacing their controls or listeners.
The empty domain-notice slot is retained for compatibility; notices are owned by
hashbin.org and must not be injected as overlays on working editors.

`mountMobileTabs` uses real tab/tabpanel semantics and arrow/Home/End keys. Its
existing behavior switches below 768 px and tracks visualViewport height.
Opt into `desktop:true` to show the same controls at every width, including a
Split tab. `select(index)` shows one panel; `select('split')` shows all panels;
`getView()` returns that index or `'split'`. `onChange` receives the panel index,
or `-1` for split, including viewport changes. Initial view is split on desktop
and the first panel on phones; explicit selections survive resizing. Consumers
must reconcile app-owned URL/view state and resize their editors/renderers.
Shared panels expose `data-fk-view="single|split"` on their parent for layout.
Include viewport-fit=cover in the app's HTML.

Dialogs keep their title and Close button above a separately scrolling body.
More uses a compact grid; phone dialogs use the available viewport with safe
areas. Use paired `--fk-text`/`--fk-panel` theme variables for readable controls;
respect reduced motion and 44 px targets. Under reduced motion `kit.css` turns
transitions off, so `transitionend` does not fire: never wait for it without a timer.

## AI (opt-in, unreleased)

Import `src/ai/index.js` explicitly; the ordinary kit entry never imports AI.
Without `config.ai`, no AI controls, frame, download or request are created.
`ai.deployments` maps exact HTTPS deployment bases (HTTP loopback for development)
to `{connection:'direct'}`, `{connection:'host',host}` or
`{connection:'gateway',url}`. The longest matching origin/path wins; unmatched
deployments have paste only. Invalid configuration throws. There is no automatic
fallback between connection modes.

`await createAi({config,type,href?,getAuthorization?,fetchSource?,models?,budget?})`
exposes `models`, `generate`, `decide`, `connect`, `disconnect`, `consent`,
`estimate`, `budget`, and `destroy`. Creation does no network work. Models have
`ref`, `capabilities`, `destination`, `pinned`, and `prices` (USD per million
input/output tokens, or null). Lists are local unless `models({refresh:true})`
is explicitly requested. Requests require explicit per-destination consent.
`connect(route,key)` retains a key only in a closure, and never returns it.
No key is allowed in configuration, URLs, documents, drafts, reports, logs or
app-origin storage. Gateway authorization is a per-call hook, never persisted.

`generate({model,messages,schema?,maxTokens,signal?,onText?,confirmedCost?})`
returns `{text,json,usage,cost,finish,timing,model,provider}`. Text and JSON are
bounded, and provider errors never echo response bodies or authorization.
Every call reserves a conservative estimate against total/day/month caps before
sending. Unknown prices require a user-confirmed maximum (`confirmedCost`).
Unsettled/aborted calls retain their reservation. The ledger is a guard, not a
provider billing guarantee. A persistent ledger must use prefixed kit storage.

`decide({model,state,questions,maxTokens?,signal?})` returns typed `answers` and
`source:'native'|'emulated'`. Questions are named Jev `choice`, `score`, `noul`,
or `box` data. Emulated answers always have `probabilities:null`. Model replies
cannot invent option IDs or native probabilities. `chooseSample` sends card
metadata only; it returns options and never navigates. Text search is available
without a model.

`createChangeRequests({ai,type,getSnapshot,getFingerprint,onApply,urlState?})`
exposes `propose`, `prepare`, `review`, `apply`, `undo`, `cancel`. Prepare supports
paste handoff without a connection. Proposals capture a normalized snapshot and
versioned prompt hash. `type.ai.describe`, `output:'edits'|'full'`, `maxBytes`,
`paths` (JSON pointers, default `['/src']`), `settingsKeys`, and optional
`validate(doc)` define the application boundary. Edit `find` strings must be
nonempty and match exactly once. Prototype paths and undeclared paths fail.
Validation runs on both proposals and stale edit rebases. Full replacements
cannot rebase. Only explicit `apply` calls `onApply`; model output is text, never
HTML or executable code. `onApply` is synchronous and follows the ordinary edit
path. Undo refuses to overwrite subsequent edits. `cancel()` on navigation
aborts generation and invalidates pending paste sessions and late responses.
Typing may leave a proposal stale but does not cancel it.

`urlState.commit(doc,{previous?,...buildOptions})` cancels pending writes and
pushes one history entry. Supplying `previous` first replaces the current entry
with the pre-acceptance document, preserving even edits awaiting the debounce.
Ordinary typing continues to use `write`/replaceState.

Model manifests, evaluation suites and reports are bounded, versioned data,
never scripts. CID loads enforce declared sizes before decoding and verify all
bytes. Model shards default to at most 64 MiB, verify before cache writes and
on every read, and resume only at verified shard boundaries. Download requires
explicit consent showing size, licence, source, memory and mirrors. Linked models
are suggestions only. Engines must be pinned, vendored and allowlisted by kit
code, and execute in workers with no unverified weight/network path.

Host protocol v1 uses a dedicated MessagePort, validates exact parent origins,
and supports bounded request IDs, streaming and abort. Connection/consent occurs
on the host origin; no key message is sent to an app. Frame creation is lazy;
host errors stay visible. Host stage output includes an exact `frame-ancestors`
header policy and immutable content hashes; staging does not deploy anything.
Gateway v1 uses `GET /v1/models`, `POST /v1/generate` (SSE text and result
events), `POST /v1/decide`; results require usage and cost. Servers must implement
authentication, exact origin policy, spending limits and request cancellation.

Evaluation uses the same validation and proposal path as real changes. Suites
reference app checks by name, carry no code, and require passing good/failing bad
references. Results are local unless explicitly exported/published; private user
cases are excluded by default. Costs, latency, success N and Wilson intervals
are separate metrics, with no composite score or unsupported winner. Reports
allowlist fields and never include keys/account data. No paid/live calls run in
CI. Live evidence names browsers actually run and records spend separately.

## Services (opt-in, unreleased)

The plan is `todo/services_plan.md` (Slice A); the frame protocol is
devicebasedauth.org's `spec/frame.md` (protocol v1, release 1.2). The kit follows the
main branches of cronly, subetha and hashbin.org and is tested against fakes of them;
a site that has not deployed its main branch yet may refuse the newer requests.

Import `src/connect/index.js` explicitly; the ordinary kit entry never imports it.
Without `config.services`, no services controls, frame, popup, notification prompt,
push subscription or request are created. Loading a link never contacts
devicebasedauth.org (DBA), cronly, subetha or hashbin.org, and never schedules, runs,
sends, uploads or subscribes. A document may carry a job definition or message draft; only an
explicit user action applies it (`jobsPanel.load(definition)` fills the editor only).

`config.services` is validated by `validateServicesConfig`; invalid configuration
throws `ServiceError` code `config`. `dba.frame` is an exact HTTPS URL ending in `/` (HTTP
only on loopback, for development). On devicebasedauth.org it must be exactly
`https://devicebasedauth.org/frame/v1.2/` (the default), `/frame/v1.1/` (same protocol),
`/frame/v1.4/` (`DURABLE_DBA_FRAME`: 1.2 plus durable gate requests), `/frame/v1.6/`
(`RECONNECT_DBA_FRAME`: 1.4 plus the capped circle-policy read, and it notices a revoked device
when connecting) or `/frame/v1/`. Any other origin is another DBA instance's frame, which must
speak protocol 1.1 or later; the frame dialog and consent name its host.

An app that uses `createDbaFrame` directly can ask for more checks, all off by default. `release`
is the exact release the frame must report. `validateConnection(message)` sees the whole
`connected` message, including grant limits and requirements that `status()` leaves out, and must
return `true`. `strict: true` closes the connection on any message outside the protocol: an
unknown type, response parts out of order, a credential header, an expired approval or an
impossible panel size. `maxResponse` lowers the 4 MiB limit on a buffered response. A refused
connection rejects everything waiting with code `frame`, sends `disconnect` and removes the frame.

Self-hosted services: `cronly`, `subetha`, `hashbin` and `notjustme` each take an optional
`origin`, an exact HTTPS origin (HTTP only on loopback) with no path, defaulting to
`https://cronly.org`, `https://subetha.us`, `https://hashbin.org` and `https://notjustme.us`.
The service's DBA audience is that origin's host, so the frame must list it as that site
(devicebasedauth.org's frames list only the defaults: another instance pairs with its own DBA
frame). Each service needs its own origin, distinct from the frame's. The validated config
carries `origin` and `audience` on each enabled service and `sites`, the origin and audience
of all four; grants, the manifest, requests, consent destinations, link and deposit pages
(`linkPage`, `depositPage`), cronly hook URLs and notjustme hand-offs use them. Requests never
fall back to a default instance.
Error messages and panel text name these hosts too: `services.hosts` is `{dba, cronly, subetha,
hashbin, notjustme}` (the frame's host and each audience), and `hostText(text, hosts)` swaps
the default hosts in fixed text for them. Config errors about devicebasedauth.org's own rules
still name it.
An explicitly configured `/frame/v1/` remains supported with its original grants-only consent;
it has no combined budget monitor. There is no silent fallback between frame releases.
`cronly` and `subetha` each take `routes` (only `['dba']` in this version),
`namespaces`, `wholeAccount`, `actions` and an optional `budget:{month}` share (at most
`services.budget.month`). cronly actions are a subset of `read`, `run`, `change`,
`account:read`; `prose` and `secrets:write` are refused. subetha actions are a
subset of `publish`, `subscribe`, `notify`, `account:read`, `topics:setup`; `notify` needs `subscribe` and
`subetha.push` (`{notification:'generic'|'text'}`, default `generic`). DBA applies a
grant's resources to every action in it and a manifest holds one grant per site, so
`account:read` needs `wholeAccount:true`; a whole-account subetha grant that holds it
names no resources and reaches every topic the account can.
`hashbin` takes `routes`, `actions` (a subset of `content:write`, `aliases:read`,
`aliases:write`, `aliases:share`, `aliases:purchase`, `account:read`; `aliases:purchase`
and `aliases:share` need `aliases:read`), `retentionMonths` (1–120, default 1) and `budget`. HashBin ignores grant
resources, so its grant always covers the whole HashBin account and it takes no
namespaces; the consent dialog says so. At least one of the three services is required.
`deployments` maps exact HTTPS deployment bases to `{dba?:boolean}` with the same
longest-match rule as AI; unmatched deployments get no services. `dba` defaults to
`false` on the frame's shared hosts (`SHARED_HOSTS`: github.io, gitlab.io, codeberg.page,
bitbucket.io, srht.site, sharepoint.com, googleusercontent.com and their subdomains) and
`true` elsewhere. `budget` takes `day` and `month` USD caps with at most six decimals
(DBA budgets are exact micro-dollars); a site's share, else the month cap, is its grant's
`spend_usd_per_month`.
`services.purpose` optionally supplies 1–1,000 plain-text characters for composite consent.
Modern connections send one `dba_app:1` manifest: the app name, actual deployment origin, purpose,
the declared per-site grants and monthly shares, and `budget.month` as the combined limit.
The frame binds the manifest to its real parent origin; the app never handles a credential.
DBA approval can lower all budgets. It defaults to daily paid checks of per-credential totals,
with hourly optional, and revokes or pauses confirmation when the combined limit is reached.
The combined limit can lag by 24 hours with daily checks or during upstream failures. Hard
per-site caps and the kit's local day/month guard still apply independently. Monitoring costs
are separate: DBA charges its published check price plus each site's normal read fee.
DBA shows link status/balances and these costs at approval; joined sharing must be enabled first.
`describe().manifest` is the exact manifest that will be sent (at most 8 KiB, else code
`config`); creation and description stay network-free. `servicesManifest` exports the same pure conversion for tooling.
There is no fallback between routes; a failed route shows its error.

Namespaces default to `[config.slug]` and match
`^[a-z0-9]+(-[a-z0-9]+)*$` (no `_`, no `--`, no leading or trailing hyphen); a
slug that does not match requires explicit `namespaces`. `'*'` means the whole
account and needs `wholeAccount:true`. Names an app passes are short names in
the same grammar, `name` for the first namespace or `namespace:name`. The client
maps them, and refuses any name outside a declared namespace before sending
(code `namespace`); items a server returns outside them are dropped:

| Service | Full name | Grant resources |
| --- | --- | --- |
| cronly job / action | `<ns>--<name>` (cronly names are `[a-z0-9-]{1,64}`) | `job:<ns>--*`, `action:<ns>--*` |
| subetha topic | `@<handle>/<ns>_<name>` (`<handle>` from subetha `GET /v1/whoami`) | `@me/<ns>_*` (subetha resolves `@me/`) |

Separators that never occur inside a namespace keep `pages` from matching
`pages-pro`. Servers enforce the same grants; the client check only fails earlier.

`await createServices({config,type,href?,budget?,storage?})` exposes `available`,
`reason`, `describe`, `status`, `connect`, `disconnect`, `forget`, `quote`,
`balances`, `balance`, `budget`, `cronly`, `subetha`, `hashbin`, `push`, `destroy`.
`status().connected` is true while the frame reports `active` or `gate_pending` (it accepts
requests while DBA waits for a gate decision); `forget()` resolves with state `revoked`.
The owner may approve fewer sites than asked; a request to a site the credential does not
name fails before sending with code `not_granted`. Creation does no network work
and creates no frame; `status()` never creates one. The frame is created on the
first `connect({consented:true})`, which must follow the consent dialog from a
user action. The frame is embedded with `referrerpolicy="origin"`: it sees the app's origin,
never its path, and `location.ancestorOrigins` keeps the real origin the frame must check.
`describe()` gives what that dialog lists: exact service origins,
the namespaces, the actions, the budget, which balances may be read and that requests go
through DBA.
Recovery deployments show why services are unavailable; an app that enables DBA
there gets the shared-origin warning. `createConnectPanel`, `createJobsPanel` and
`createMessagesPanel` (with `src/connect/ui/connect.css`) are the text-only UI.

Credentials, DPoP proofs and device keys never reach the app origin: the frame
holds them and makes requests on the app's behalf over a MessagePort (frame
protocol v1). The client posts the port only to the exact frame origin, requires
`ready.embedder` to equal its own origin, bounds message sizes and in-flight
requests, and never puts service data in URLs, documents, drafts, the library,
reports or logs except non-secret ids (job names, run ids, topic names, message
ids, the push endpoint id). An unlinked service account yields a typed
`not_linked` error naming the service, with `linkUrl`; the UI opens that
service's page from a click and never automates linking. subetha's
`GET /v1/whoami` returns `{handle}` (one charged request, recorded in the
ledger); the client caches the handle after the first success. `{handle:null}`
yields a typed `no_handle` error with `linkUrl`, and the UI opens subetha.us
from a click so the user can choose one; null is not cached.

`services.cronly` exposes `jobs.list()` (`GET /api/jobs?prefix=<ns>--`, items with
`runtime {nextFire, paused, lastOutcome}`), `jobs.get(name)`,
`jobs.save(name,definition,{confirmedCost})`, `jobs.pause|resume|remove(name,{confirmedCost})`,
`actions.get(name)`, `actions.save(name,httpAction,{confirmedCost})`,
`run(name,input,{confirmedCost})`, `runs.list({job?,status?,cursor?})` (→
`{items, nextCursor, summary}`), `runs.get(id)` (cronly's documented `result`: output type,
text, content type, truncation, console, error), `triggers.list(name)`,
`triggers.create(name,{rate?,verify?},{confirmedCost})`, `triggers.revoke(name,id,{confirmedCost})`
and `explainCron(text,{timezone?})`. `once.schedule(name,{at,input?},{confirmedCost})` runs a saved
job once at a UTC instant up to 30 days ahead (`at`: a Date, epoch milliseconds or an ISO
timestamp ending in Z): quote `cronly.once.schedule` first, whose `cost` is the scheduling price
and `executionCost` the most the run may cost; scheduling sends the quote's definition hash and
that execution limit, so a changed job or a higher price is refused. `once.list(name)`,
`once.get(name,id)` and `once.cancel(name,id,{confirmedCost})` (409 `already_dispatched` once it
may run) complete it; states are `scheduled`, `dispatching`, `dispatched`, `cancelled`, `refused`
and `needs_attention`. A job definition is cronly's (`action`, `cron`,
`timezone`, `overlap`, `missed`, `retries`, `enabled`, `budget` in USD, sent as integer
micro-dollars) and names a namespaced action; actions are HTTPS `http` actions only, with
cronly's body, header and status-range limits checked first; `{{var.}}`/`{{secret.}}`
need whole-account access. Scheduled runs are bound to the credential that saved the job.
A new trigger's URL and verification secret are returned once, shown once, never stored.
`services.subetha` exposes `send(name,{title?,message,priority?,tags?},{confirmedCost})`
(→ `{id, duplicate}`), `subscribe(names,{since?,tags?,tagsAny?,priority?,signal,onMessage})`
(NDJSON over fetch through the frame), `poll(names,{since?,…filters})`, `get(name,id)`
(`?id=`, null when gone) and `ack(name,id,{via?})` (`{acked:false}` when the message has
expired). Encrypted messages arrive with `encrypted:true` and no text. A topic subetha
has not seen yet answers 404: polls treat it as empty and a live subscription joins it
once it exists (checked every minute). The last seen message id per topic is kept in
prefixed localStorage so opening the app catches up. `policy(name)` (needs `subscribe`; free)
reads a topic's `{publicRead, retentionSeconds, dailyCap, monthlyCap, maxCostPerMessage,
ratePerMinute, burst}` (money in USD), or null before the topic exists; `setPolicy(name,fields)`
(needs `topics:setup`; free) creates the topic or sets those fields, and subetha keeps the rest
of the policy as the account set it.

`services.hashbin` uploads at most 1 MiB through the frame (larger documents use
`HashBinStore`): `publish(bytesOrText,{contentType?,retentionMonths?,confirmedCost})` →
`{cid, size, expiresAt, cost, extended}`. The CID is computed locally first and HashBin's
answer must match it (else `invalid_response`). Uploading bytes HashBin already holds extends
their retention and is charged again (`extended:true`). `aliases.list()` (personal aliases,
`changesLeft`, `monthlyPrice`), `aliases.resolve(name)` (→ `{cid, source}`),
`aliases.create(name,cid,{months?,confirmedCost})` (12 months by default, with a fresh
`request_id`) and `aliases.point(name,cid,{expected?})` (free, but counted toward the owner's
changes a day). More: [named-documents.md](named-documents.md). Alias names follow HashBin's grammar and are refused before sending otherwise.

`services.balances()` returns the last balance each site reported on an ordinary reply
(`X-Balance-Microdollars` or `balance_microdollars`; free, possibly stale or absent).
`services.balance(service)` reads that site's DBA account summary (one metered request,
needs that site's `account:read`) → `{balance, held, spentToday, spentMonth, caps, status, asOf}`.

Every paid call (cronly saves, pause, resume, remove, run and trigger changes; subetha
send; HashBin publish and alias purchase) is quoted first with
`services.quote(operation,...args)`. cronly and subetha quote by sending the same request
as a dry run (cronly `?dry_run=1`, subetha `X-Dry-Run: 1`) and return the J8
`price_microdollars`, `sufficient` and balance. HashBin has no dry run (a `dry_run` query
would upload and charge), so its publish quote comes from its public calculator
(`POST /api/payments/calculate`; 64 bytes or less is inline and free) and every upload
carries the confirmed price as `max_cost_cents`, which HashBin enforces before charging
(409 `max_cost_exceeded`); alias quotes come from the alias list's monthly price. Paid cronly
and subetha requests carry an `Idempotency-Key`; HashBin's preflight allows neither that nor
`X-Dry-Run`, and neither is sent. Turning on push has no per-call charge; its quote reads
subetha's public price table and shows the ongoing per-message and per-day prices. The call needs a `confirmedCost` of at least that quote for the
same operation and arguments (one confirmation per quote, valid ten minutes,
else code `quote_required`), and reserves it against the kit budget (the
`src/core/budget.js` ledger, key `<prefix>:services:budget`) before sending (else
code `budget`). Reads are not quoted; a cost they report is recorded. The ledger
is a guard; the DBA grant's `spend_usd_per_month` and the services' own caps
enforce. A 402 (or HashBin's 400 `insufficient_balance`) is code `payment_required` with
`depositUrl` (each site's fixed deposit page, never taken from a response) and `required`.
Responses are bounded before decoding (4 MiB, 64 KiB per NDJSON line, 64 KiB of run
result text). Job results, messages and push payloads are untrusted
text: rendered as text, never HTML, never run, never navigated to, and applied
to a document only by explicit action. Errors never echo response bodies.

`services.push` exposes `status()`, `quote(names)` (also
`services.quote('subetha.push.enable',names)`), `enable({names,confirmedCost})`,
`disable()`, `refresh()` and `onOpen(callback)`. `enable` must be called synchronously in a
click: it requests notification permission and reserves the budget before any
await, then reads subetha's VAPID key, subscribes the app's own service worker,
and registers a `webpush` endpoint and its topics in one `POST /v1/endpoints` through the
frame (`subetha:notify`); deselected topics are unsubscribed, and an endpoint subetha reused
is never deleted. Only the endpoint id and topic names are stored, in prefixed localStorage.
`disable` unsubscribes and deletes the endpoint (404 counts as done); `refresh` reconciles
the stored topics with subetha's list. Apps import `src/offline/sw-push.js` after `sw-core.js`, optionally
setting `self.FragmentKitPushConfig = {notification, appName, ackOrigin}` (`ackOrigin`: the
app's subetha origin when self-hosted, an exact `https://host[:port]` with no trailing slash;
default `https://subetha.us`; anything else throws). It holds no
credentials and never contacts the frame. It shows text-only notifications (no
icon, image, actions or message URLs; `generic` shows only the topic, as does any
encrypted message), and on click focuses or opens the app at its scope root. On that click
it also acknowledges delivery: if the payload's `ack_url` is exactly
`<ackOrigin>/v1/hooks/webpush/ack` with that message's topic and id and a 22-character
token, the worker sends one credential-free `no-cors` POST to it (no referrer, no cookies,
`keepalive`); any other URL is ignored. It and hands over only
`{topic, id}` by `postMessage` (queued until the page asks), never in a URL.
`onOpen` receives `{name, id}`; the page then fetches and acks the message.
iOS delivers Web Push only to installed web apps.

## Services, Slice C: P2PMFA and notjustme.us (draft for 0.7.0, not implemented)

**Draft.** Nothing in this section is in any release. "Pending operations", the drill part of
`services.notjustme`, P2PMFA handoffs and the signed-link reader are built on `main`
(unreleased, against fakes and fixtures); `reveal`, the circle-policy quote and the signed-link
writer are not implemented. The plan, with the owner's decisions N1–N5, is `todo/p2pmfa_notjustme_plan.md`.
Names and limits here may change until 0.7.0 is released; after that, this section is the
contract. Parts marked *needs* depend on work in another repository that is not done.

Everything in the Services section above still applies. In addition:

- Loading a link never contacts P2PMFA, notjustme.us or DBA, opens no handoff and verifies
  nothing, including a link that carries a P2PMFA signature.
- The kit never holds, uses or verifies P2PMFA pair keys or signatures, never approves a vault
  request, and never shows "verified" for anything it did not verify itself.
- Gates are enforced by DBA or by the vault. The kit offers no client-side gate for local
  actions.

### Configuration

`validateServicesConfig` accepts two new members; anything else stays as in 0.6.0.

```json
"services": {
  "notjustme": { "routes": ["dba"], "actions": ["request"], "secrets": ["sec_0123456789abcdef0123"], "reveal": false, "budget": { "month": 0.1 } }
},
"p2pmfa": { "check": true, "signedLinks": true }
```

- `services.notjustme.actions` is exactly `['request']`; `approve` and `manage` are refused
  (code `config`), because approvals are device-signed on notjustme.us. `routes` is `['dba']`.
  `reveal` must be `false` or absent in this version (code `config`); `true` waits for
  notjustme.us's requester frame (N1, V-5). The audience is exactly `https://notjustme.us`.
- DBA app manifests name only devicebasedauth.org's sibling sites, so an app that includes
  `notjustme` connects with plain grants: `describe().manifest` is `null`,
  `describe().combinedBudget` is `false`, the consent dialog says DBA keeps no combined monthly
  limit (each site's limit still applies, as does the kit's own day/month budget), and
  `servicesManifest` refuses such a configuration (code `config`). *Needs* DBA FK4 to change.
- `services.notjustme.secrets` is required: 1–8 distinct secret ids (`^sec_[0-9a-f]{20}$`). The DBA
  grant for `notjustme:request` always names exactly those as resources `secret:<id>`, because
  notjustme.us treats a credential without resources as the person's own device (every account
  route, and reveals); with resources it allows only listing, opening drills, getting and
  cancelling requests on those secrets (its K3, built, not deployed). The owner may narrow the
  grant further when approving. The kit refuses a secret id that is not configured, or not in
  the approved grant, before sending (code `not_granted`).
- `p2pmfa` is outside `services` and validated by `createConfig` (`validateP2pmfaConfig`): it
  makes no requests and needs no consent. `check` and `signedLinks` are booleans that default to
  `false`. `origin` names another P2PMFA instance (an exact HTTPS origin with no path; default
  `https://app.p2pmfa.org`); any other field throws. Hand-offs open only that origin and accept
  messages only from it.

### Pending operations (gated calls)

**Built on `main` (C2), unreleased, tested against a fake frame only.** A paid request through
the frame may be held by a DBA gate: a P2PMFA circle (DBA B19) or a vault procedure answered
through a DBA `webhook` gate (N2). With frame release 1.4 or later (DBA B20 FK1, built in DBA
but not deployed), the kit sends paid, buffered calls with `durable: true`; a gate that holds one
answers `pending`, and the caller's promise then resolves with `{pending: id}` instead of a
result; it does not reject. This applies to every quoted call: cronly saves, pause, resume,
remove, run and trigger changes, subetha send, HashBin publish and alias purchase. The frame
keeps at most 8 such requests per app origin: with 8 open, the next call is sent without
`durable` and waits up to five minutes as with release 1.2. Older frames behave as before.

`services.pending` (null when services are unavailable) exposes `list()`, `get(id)`,
`refresh()`, `resume(id, ...originalArguments)`, `cancel(id)` and `onChange(callback)` (returns
an unsubscribe function; also called when another tab changes the list). An item is
`{id, service, operation, name, digest, state, notBefore, expiresAt, missing, cost, created}`,
where `name` is the call's first argument after quoting (a short job or topic name, or the
HashBin CID), `cost` the confirmed price held, and times are epoch seconds (`created` is ms):

| `state` | Meaning |
| --- | --- |
| `waiting` | The gate has not allowed the request yet. `missing` is DBA's plain-text summary (control characters removed, at most 200 characters), rendered as text |
| `ready` | The gate allows it; `resume` may send it |
| `done` | Sent and answered; `resume` returned the original method's result |
| `denied`, `expired`, `cancelled` | Finished without sending; the reservation is released |
| `uncertain` | Sent, but the reply was lost. It is never resent and its reservation stays held |

- `refresh()` asks the frame for each open item's state (`gate_status`, one metered DBA read
  each, at most every 2 seconds per request); the frame's `pending`, `allowed`, `denied` and
  `expired` become `waiting`, `ready`, `denied` and `expired`, and a gate request the frame no
  longer knows is `expired`. `missing` is empty until the first `refresh()`. `cancel(id)`
  withdraws it (`cancel_gate`) and releases the reservation: `cancelled`, or `expired` when DBA
  had already decided (an approval is then given up, not sent). Both need a connected frame.
  DBA keeps an approval only five minutes, so resume soon after an item turns `ready`.
- `resume(id, ...originalArguments)` must be called from a click. The app passes the original
  call's arguments again (for example `resume(id, documentText, {contentType})`); a
  `confirmedCost` among them is ignored, because the originally confirmed price is reused
  (HashBin's `max_cost_cents` included). The kit rebuilds the request and compares its digest,
  SHA-256 over the method, full URL, content type and body bytes, with the stored one; a
  difference fails with code `digest_mismatch` and sends nothing. A different first argument
  fails with code `invalid`, as does an item that is not `waiting` or `ready`. The frame
  refuses a request that does not match (`gate_mismatch`); one the gate has not allowed yet
  comes back `gate_pending` without being carried out. Both leave the item open. A resume
  the gate denies fails with `gate_denied` and the item becomes `denied`. The resent request reuses the original
  idempotency key (and, for an alias purchase, the original request id).
- One tab resumes an item at a time: a 60-second lease in the stored item; another tab gets code
  `busy` until it ends.
- The kit stores only `{id, service, operation, name, digest, key, gateRequest, budgetId, cost,
  state, notBefore, expiresAt, missing, created, lease}` in prefixed localStorage
  (`<prefix>:services:pending`, at most 64 KiB), at most 20 items, dropping the oldest finished
  ones first; a list of 20 open items refuses another (code `limit_exceeded`, and the new gate
  request is withdrawn). It never stores a body, message text, credential or proof. A damaged
  list reads as empty.
- The kit-budget reservation made by the original click stays held while the item is open and
  is released when it finishes without sending. Paid reservations now carry a ledger id
  (`budget.reserve(cost, {id:true})`), so a later page load can settle or release them with
  `budget.adjust(id, cost)`; older ledgers without ids still load.
- *Needs* DBA frame 1.4. A frame that never sends `pending` (1.2, 1.3) keeps today's behaviour:
  it waits five minutes, then the call fails with `gate_timeout`, and no item is created. No
  frame URL for 1.4 is accepted yet; the kit adds it once devicebasedauth.org publishes it.
- UI: `createConnectPanel` shows a "Waiting for approval" list (`createPendingList`) with
  Check approvals and Cancel. It offers Send now for a `ready` item only when the app passes
  `onResume(item)`, since only the app can supply the original arguments.
- With frame 1.3 or later and a known gate, `services.quote` adds
  `gate: {quorum, minimumWaitSeconds}` from the capped `dba:circles:read` policy read; that
  read is itself quoted. Without it, a quote may say only that the account can require others'
  approval.

### `services.notjustme`

Built on `main` against a fake vault (`testing/fixtures/services/fake-notjustme.js`), except
`reveal`. `client.notjustme` is `null` unless configured and available.

- `requests.open(secretId, {purpose, kind: 'drill'})` → a request view. Only drills in this
  version: the procedure's people and witnesses check and sign, and nothing is released.
  `purpose` is 1–280 plain-text characters (code `invalid` otherwise); the vault shows it to
  approvers. The kit makes the ephemeral P-256 key the vault requires, sends only its public
  half and discards the private half at once. Opening is not quoted (the vault charges
  nothing yet; any cost a reply reports is recorded) and not resumable: the vault does not
  deduplicate opens, so call it once per click.
- A request view is frozen and bounded: `{secret, digest, state, final, kind, purpose,
  matchingNumber, openedAt, expiresAt, missing}`, with `state` one of the vault's `open`,
  `ready`, `released`, `rehearsed`, `cancelled`, `vetoed`, `denied`, `expired`; `purpose`
  (≤ 500) and `missing` (≤ 200) are text with control and format characters removed.
  `matchingNumber` (two digits) lets approvers check they see the same request.
- `requests.get(secretId, digest)`; `requests.list(secretId)` → at most 100 views, newest
  first (summaries: no `matchingNumber` or `missing`); `requests.cancel(secretId, digest)`.
  Secret ids match `^sec_[0-9a-f]{20}$` and digests `^[A-Za-z0-9_-]{43}$` (code `invalid`).
- `requests.watch(secretId, digest, {signal, onState, interval})` polls while the page is
  visible, at most once a minute by default (never under 1 s), calls `onState` on each change
  and resolves at a final state or abort. There is no push in this version.
- `handoff.approve(secretId, digest)` opens `https://notjustme.us/app/#/s/<id>/r/<digest>` in a
  new tab with `noopener,noreferrer` and nothing else, and returns that URL.
- `createRequestsPanel({services, container, secrets})` (from `src/connect/index.js`): pick one
  of the app's `secrets` (`{id, label}`), give a purpose, start a drill, follow and cancel
  requests, and open notjustme.us to approve. Text only.
- `reveal(secretId, digest, onValue)` is **not built**: it needs `reveal:true` (N1) and
  notjustme.us's embeddable requester frame (V-5). It must be called from a click. The vault
  frame, not the kit, makes the ephemeral key, gathers the shares, rebuilds the value and
  re-keys the secret, and then posts the value once to the exact embedder origin. The kit calls
  `onValue(string)` once (at most 4 KiB of text) and keeps no reference. The value is never
  written to storage, URLs, documents, drafts, the library, reports or logs. Before
  connecting, the consent dialog says that this app's origin will see the value. This is the
  one exception to "credentials and keys never reach the app origin"; AGENTS.md changes
  together with the implementation.

### P2PMFA handoffs

`createP2pmfaHandoffs({config})` (from `src/connect/index.js`; built on `main`) exposes
`check(cid)`, `verify(cid, token)`, `sign(cid)` and `pasteToken(text)`, plus `enabled` (the
flags). A call whose flag is off throws code `unavailable`. Each opens a new tab on
`https://app.p2pmfa.org`, and must be called from a click:

| Call | Needs | Opens | Tab |
| --- | --- | --- | --- |
| `check(cid)` | `check` | `#/check?cid=<CID>` (P2PMFA FK1, built there, not deployed) | `noopener,noreferrer` |
| `verify(cid, token)` | `signedLinks` | `#/verify-link?cid=<CID>&token=<token>` (P2PMFA FK2, built there, not deployed) | `noopener,noreferrer` |
| `sign(cid, {signal})` | `signedLinks` | `#/sign-link?cid=<CID>` (P2PMFA FK2, built there, not deployed) | no `noopener` (N4), but see below |

P2PMFA accepts only a full 94-character CID (a document over 64 bytes); a shorter kit CID,
which embeds its content, a URL or anything else throws code `invalid` (`p2pmfaCID(value)`
tells which). Nothing else is ever put in these URLs: no name, code, document text or setting.
Results stay on app.p2pmfa.org; the kit never receives or shows a verification result.

`sign` resolves when the user pastes the token P2PMFA shows (`pasteToken`, which trims and
checks it and returns it). app.p2pmfa.org sends `Cross-Origin-Opener-Policy: same-origin`, so
the tab has no opener and looks closed to the kit at once: N4's `postMessage` return cannot
happen, and paste is the only path (P2PMFA `spec/link-v1.md`). The kit still accepts
`{source: 'p2pmfa', type: 'link-token', cid, token}` from exactly that tab and
`https://app.p2pmfa.org` for the same CID, should P2PMFA ever relax that header; anything else
is ignored. `sign` rejects with code `blocked` if the browser refuses the tab, and `aborted`
when `signal` aborts or a newer `sign` replaces it. Tokens are 349 characters. A token is
useless until the writer exists (below).

`createP2pmfaNotice({handoffs, intent, cid, container})` renders, beside a loaded document,
"This link carries a P2PMFA signature. This app has not checked it; only P2PMFA can verify it."
with "Verify in P2PMFA" for a signed link, and "Check who sent this" when checks are on. `cid`
defaults to `intent.cid`; for a `v1.` link the app passes the document's CID. It never says
"verified" and renders nothing when neither applies.

### Signed links (reader built on `main`; writer later)

A link may carry one P2PMFA token after its document part:

```
#<CID>~P2PMFA-LINK1.<base64url>
#v1.<payload>~P2PMFA-LINK1.<base64url>
```

The token matches `^P2PMFA-LINK1\.[A-Za-z0-9_-]{16,1024}$` and is checked before anything is
decoded. `parse` returns the usual intent plus `signature: {scheme: 'p2pmfa-link-1', token}`;
`~` occurs in neither a CID nor the lz-string URI alphabet, so after those two forms the
split is unambiguous. There, a `~` followed by anything but one valid token fails visibly (the
URL identity rule) and the document is not opened. In every other fragment form (legacy
readers, `src=`, `h1=`, percent-encoded source) `~` stays ordinary text and no signature is
recognised. The signature never
changes the document, its CID or its drafts, and `build` drops it. The pattern is exported as
`LINK_SIGNATURE`.

Readers older than 0.7.0 misread these links: a CID followed by `~…` falls through to the
percent-encoded source branch and opens the wrong document. **No kit writes signed links**
until every fleet consumer has shipped a 0.7.0 or later reader for at least one minor release
(see Versions). Until then `build(doc, {signature})` and `link(url, cid, {signature})` throw.

## Bug reports and feature requests

Reporting is on by default: [bug-reports.md](bug-reports.md).

## Versions

Pin exact runtime versions; upgrades are explicit. Major changes cover URL,
envelope, storage or API breaks. Roll out readers across the fleet before
switching writers. Release tags never move. Reusable major workflow aliases need
an explicit repository release policy; exact immutable version tags work as well.

## Consumer contract fixtures

A testing adapter may provide source(text), returning a valid program containing that text. All source identity, draft, Publish, QR and sharing fixtures use this factory for both writes and expected reads. It defaults to the original text. Structured formats can keep their production validator strict, for example source: text => '# apptron snapshot v1\n-- main.sh --\necho '+JSON.stringify(text)+'\n'. The hook supplies test data only; runtime adapters still validate it normally.
