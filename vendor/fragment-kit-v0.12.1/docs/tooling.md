# Development and distribution

```
npm ci
npm test
npx playwright install chromium firefox webkit
npm run demo
npm run check
npm run test:browser
npm run serve
```

Open http://127.0.0.1:8000/demo/. For the optional Services panel, also run
`npm run serve:fake-dba`: it serves the fake devicebasedauth.org frame (with
fake cronly and subetha in-process) from a second loopback origin,
http://127.0.0.1:8001. The fake approves in its own panel instead of a popup and
never makes a network request; it is a test fixture, never a deployment. `npm run demo` regenerates this repository's
unreleased pinned consumer, cover images and offline manifest. It never rewrites
other consumer directories. Once v0.3.4 is published, bump the version and demo
paths before preparing another runtime release.

`vendor-sync.mjs sync --target APP --to vX.Y.Z` copies a local pinned source or
downloads an exact published release. `--check --target APP` validates every
hash and rejects missing/extra files. CI adds `--published` to compare the entire
manifest against the GitHub Release, preventing edited bytes plus edited hashes
from passing. Releases come from this repository's GitHub releases unless `--repo owner/name`
names another (a fork of the kit); the reusable `kit-check.yml` takes the same as its
`release-repository` input, and this repository's release workflow passes its own repository.
Releases contain a tarball, manifest and SHA256SUMS; prepare them
with `npm run release:prepare`. Preparation does not tag or publish.

`offline-assets.mjs --config offline.config.json [--check]` hashes the complete
ship list and builds an app-prefixed version. Never include the output manifest
in its own inputs. CDN fallback bytes must match the remote asset's hash.

`render-gallery.mjs --config gallery.config.mjs [--check]` accepts a catalog,
baseURL, output directory, dependency files and `renderCover(page,example)` hook.
The hook returns a locator or page for capture. Check mode validates renderer,
dependencies, catalog entries and PNG hashes without launching a browser.

`check.mjs` validates runtime syntax, CSP-safe code and all vendor pins, including
the SDK's independently recorded upstream SRI. `--config app-config.json` adds
app prefix/viewport/CSP/resource checks; a `sandboxBootstrapHash` field verifies
the SDK bootstrap hash. `sandboxDomBootstrapHash` verifies the DOM bootstrap
from the separately pinned `vendor/hashbin-sdk-v0.6.0.mjs` (v0.7.0 has the same hash). Import that SDK
explicitly for `createSandbox({execution:'frame'})`; its default execution mode
remains a worker. The DOM frame has only `allow-scripts` and an opaque origin.
Include the exported `DOM_SANDBOX_BOOTSTRAP_HASH` in the parent page's script CSP.
Static checks complement the runtime layout contracts. When the app config has a
relative `selfHosted.manifestUrl`, `check.mjs` also verifies that directory offline.

`self-host-256t.mjs [--dir 256t] add <cid|link>…` downloads 256t content from 256t.us,
verifies it against its CID, writes `<dir>/<cid>` and lists it in `<dir>/index.json`;
`--from` takes a 256t mirror URL or a local directory instead of 256t.us (bytes are
verified either way); `sync` fetches listed CIDs whose files are missing; `check` (offline) fails on a missing,
mismatched or unlisted file. Add a gallery's CIDs here so the gallery works without HashBin.

Reusable workflows accept consumer commands/config paths; Actions and npm
dependencies are pinned. Caller repositories retain their own engines and build
steps. Release workflows run tests and package on exact semver tags. Pages stages
only docs/demo assets and verifies a marker after deployment. Configure GitHub
Pages to deploy via Actions in repository settings before its first run.

Consumers running the contracts need `@playwright/test` as a pinned development
dependency, alongside their existing browser runner. Provide an ESM config that
exports the selectors and `build(page,doc,canonical)`, `getDocument(page)`,
`edit(page,source)`, `openMore(page)` hooks used by `testing/contract/adapter.js`.
The default adapter targets Fragment Notes. The HashBin routing fixture is demo
specific; consumer adapters supply `configureHashBin(context,clientId)` to inject
the test configuration. Set `kitURL`, `example`, `tabs`, and `cachePrefix` for the
consumer. Keep service workers blocked for network
mocks; the offline suite explicitly enables them.

`testing/contract/services.spec.js` runs only against this repository's loopback
demo. Playwright starts both servers. It checks that loading links contacts no
service and creates no frame, prompt or push subscription; that the full
connect, jobs and messages flow passes through the fake frame with no credential
or proof reaching the app origin; that results and messages stay text; and that
an unreachable frame fails visibly with no other route. Node tests
(`tests/connect.test.js`, `tests/sw-push.test.js`) cover configuration,
namespaces, quotes and budget, Web Push and the worker's notifications against
`testing/fixtures/fake-dba/frame-core.js` and `testing/fixtures/services/`.

Consumer contract adapters can define `getSource(page)`, `getDocument(page)`,
`edit(page,src)`, `isWrittenURL(href)`, `offlineAsset`, and `installHashBinMock(context,source)`.
Ace and other editors should read their actual document model. If the SDK also
provides the execution sandbox, the mock hook must preserve those exports while
replacing only HashBinClient. Legacy writers still pass URL identity contracts.
