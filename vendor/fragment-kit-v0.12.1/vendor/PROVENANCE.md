# Pinned runtime dependencies

No runtime CDN imports. `integrity.json` records SHA-256 and SHA-384 SRI for
every vendored file; `tools/check.mjs` verifies them.

* lz-string 1.5.0 (MIT), https://github.com/pieroxy/lz-string/tree/1.5.0.
  Original UMD copied from GnuPlotOnline/vendor/lz-string.min.js; ESM distribution
  copied byte-for-byte from sheets/vendor/lz-string@1.5.0/index.js. The bounded
  decoder in src/core/compression.js derives from Sheets' bounded decoder.
* jsQR 1.4.0 (Apache-2.0), https://github.com/cozmo/jsQR.
  `jsqr/jsQR.js` and LICENSE-jsQR extracted from
  https://registry.npmjs.org/jsqr/-/jsqr-1.4.0.tgz. The package.json wrapper
  selects CommonJS for Node; browser UMD exports onto self.
  `jsqr/jsQR-fk.js` is a reproducibly generated derivative from the pristine file,
  produced by `node tools/vendor-jsqr.mjs`. It corrects the version-23 alignment
  centers from `[6,30,54,74,102]` to `[6,30,54,78,102]`. The upstream 1.4.0
  table cannot decode the independently encoded version-23/L fixture. The original
  npm bytes are retained, and CI checks the exact documented transformation.
* HashBin SDK v0.4.0, https://hashbin.org/sdk/v0.4.0/hashbin.js.
  Copied byte-for-byte from GnuPlotOnline/vendor/hashbin-sdk-v0.4.0.mjs and
  checked against hashbin.org/frontend/sdk/v0.4.0/integrity.json:
  `sha384-zzmaXw5svWRp0YF//G5ytyeqEowixccM/hHVDth46FnGrIlPS7fPki5vbhv+bWCr`.
  LICENSE-hashbin accompanies the SDK.
* HashBin SDK v0.6.0, https://hashbin.org/sdk/v0.6.0/hashbin.js.
  Copied byte-for-byte from the deployed immutable URL on 2026-11-13 and
  verified against https://hashbin.org/sdk/v0.6.0/integrity.json:
  `sha384-7D/4nLe9A/bjsg1SEKYmndlQBNPg1WLMZBwOyoMRZDRv92cOuz3PgZgdpH4DQACS`.
  It adds opaque DOM execution and `resolveAlias`. Since runtime 0.6.0 it is the
  HashBinStore default import; the v0.4.0 bytes stay vendored and unchanged for
  consumers that pass `loadSDK` explicitly. LICENSE-hashbin also covers it.
* HashBin SDK v0.7.0, https://hashbin.org/sdk/v0.7.0/hashbin.js.
  Copied byte-for-byte from hashbin.org/frontend/sdk/v0.7.0/hashbin.js on
  2026-12-08 and checked against its integrity.json:
  `sha384-K9w0gFkAbvv/pTnPWddDQBOd5GnfO66M7VBaqUXIFrlqbGGOHSKSN3KlMs2WyWC+`.
  It adds self-hosted 256t content with content-host fallback. Since runtime
  0.8.0 it is the HashBinStore default import; v0.4.0 and v0.6.0 stay vendored
  unchanged. LICENSE-hashbin also covers it.
* SubEtha problem report client v0.1.0 (MIT), `@subetha/sdk/reports`,
  https://subetha.us/sdk/v0.1.0/reports.js. Copied byte-for-byte on 2026-12-23 from
  the build of https://github.com/curtcox/subetha at `fda618b`
  (`sdk/js/dist/reports.js`): `sha384-7drxCEhv7+N4DP+AMcwVEKxhBRxRrwPZo+HPAjG/xgLbybp3Nws3KQ5BZspk3im9`.
  LICENSE-subetha accompanies it. It has no dependencies and makes no request
  before a report is sent.
* Nayuki byte-mode QR encoder (MIT notice in src/qr/encode.js), and the
  LocalDrafts / ShareClient extraction from GnuPlotOnline. The latter retain
  vendor/LICENSE-graphvizonline for the shared template lineage.

Upgrades require deliberately updating pinned bytes, provenance, integrity,
and the kit version. Keep original distributions unchanged; documented derivatives
must have a reproducible generator and an independent conformance test.
