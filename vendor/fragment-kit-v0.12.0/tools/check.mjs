#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { args, inside, walk, readJSON } from './lib.mjs';
import { fileURLToPath } from 'node:url';
import { prepareJsQR } from './vendor-jsqr.mjs';
import { makeManifest,verifyManifest } from './vendor-sync.mjs';
import { check as checkSelfHosted } from './self-host-256t.mjs';
import { validateSelfHostedConfig } from '../src/core/self-hosted.js';
import { validateProblemReports } from '../src/core/problem-reports.js';

/** The SRI each HashBin SDK release published upstream, kept apart from vendor/integrity.json so both must agree. */
export const UPSTREAM_SDK_SRI = Object.freeze({
  '0.4.0': 'sha384-zzmaXw5svWRp0YF//G5ytyeqEowixccM/hHVDth46FnGrIlPS7fPki5vbhv+bWCr',
  '0.6.0': 'sha384-7D/4nLe9A/bjsg1SEKYmndlQBNPg1WLMZBwOyoMRZDRv92cOuz3PgZgdpH4DQACS',
  '0.7.0': 'sha384-K9w0gFkAbvv/pTnPWddDQBOd5GnfO66M7VBaqUXIFrlqbGGOHSKSN3KlMs2WyWC+',
});

export async function check({ root = fileURLToPath(new URL('../', import.meta.url)), appConfig,withoutBrowserEngine=false } = {}) {
  await prepareJsQR(true);
  const omitted=withoutBrowserEngine?new Set((await verifyManifest(root,{withoutBrowserEngine:true})).optionalFiles):new Set();
  if (!appConfig && await fs.stat(path.join(root, 'demo')).catch(() => null)) {
    const pkg = await readJSON(path.join(root, 'package.json'));
    const { KIT_VERSION } = await import(new URL('file://' + path.join(root, 'src/core/version.js')).href);
    if (KIT_VERSION !== pkg.version) throw new Error(`src/core/version.js (${KIT_VERSION}) differs from package.json (${pkg.version}).`);
    const current = await makeManifest(root);
    const recorded = await readJSON(path.join(root, 'manifest.json'));
    const consumer = await readJSON(path.join(root, `demo/vendor/fragment-kit-v${current.version}/manifest.json`));
    if (JSON.stringify(current) !== JSON.stringify(recorded) || JSON.stringify(current) !== JSON.stringify(consumer)) throw new Error('Pinned demo or release manifest differs from source. Run npm run demo.');
  }
  const pins = await readJSON(path.join(root, 'vendor/integrity.json'));
  for (const [file, expected] of Object.entries(pins.files)) {
    if(omitted.has('vendor/'+file))continue;
    const data = await fs.readFile(inside(path.join(root, 'vendor'), file));
    for (const [key, actual] of [['sha256', createHash('sha256').update(data).digest('hex')], ['integrity', 'sha384-' + createHash('sha384').update(data).digest('base64')]]) {
      if (actual !== expected[key]) throw new Error(`Vendor ${key} mismatch: ${file}`);
    }
  }
  for (const [version, integrity] of Object.entries(UPSTREAM_SDK_SRI)) {
    if (pins.files[`hashbin-sdk-v${version}.mjs`]?.integrity !== integrity) throw new Error(`HashBin SDK differs from the upstream v${version} SRI.`);
  }
  for (const file of Object.keys(pins.files)) {
    const version = /^hashbin-sdk-v(.+)\.mjs$/.exec(file)?.[1];
    if (version && !Object.hasOwn(UPSTREAM_SDK_SRI, version)) throw new Error(`HashBin SDK v${version} has no upstream SRI.`);
  }
  const scripts = [];
  for (const directory of ['src', 'tools', 'testing', 'tests', 'demo']) {
    try {
      for (const file of await walk(root, directory)) {
        if (file.startsWith('demo/vendor/')) continue;
        if (/\.(m?js|cjs)$/.test(file)) scripts.push(inside(root, file));
        if (file.startsWith('src/') && /\.(m?js|cjs)$/.test(file)) {
          const text = await fs.readFile(inside(root, file), 'utf8');
          if (/sk-(?:proj-|or-v1-|ant-api\d+-)[A-Za-z0-9_-]{20,}/.test(text)) throw new Error(`Possible embedded AI credential: ${file}`);
          if (/\beval\s*\(|new\s+Function\s*\(/.test(text)) throw new Error(`CSP-unsafe runtime code: ${file}`);
        }
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  await checkSyntax(scripts);
  if (appConfig) {
    const config = await readJSON(appConfig), appRoot = path.dirname(path.resolve(appConfig));
    if(withoutBrowserEngine&&config.ai?.routes?.includes('browser')&&Object.values(config.ai.deployments).some(d=>!['host','paste'].includes(d.connection)))throw new Error('Local browser routes require engine files. Disable the browser route or use only host deployments.');
    if (!config.storagePrefix || !config.slug) throw new Error('App config requires storage and cache prefixes.');
    const html = await fs.readFile(path.join(appRoot, 'index.html'), 'utf8');
    if (!/viewport-fit=cover/.test(html)) throw new Error('Missing viewport-fit=cover.');
    for (const file of await walk(appRoot)) {
      if (file.startsWith('vendor/') || !file.endsWith('.js') || file.endsWith('domain-migration.js')) continue;
      const source = await fs.readFile(inside(appRoot, file), 'utf8');
      for (const match of source.matchAll(/(?:localStorage|sessionStorage)\.(?:getItem|setItem|removeItem)\(['"]([^'"]+)/g)) {
        if (!match[1].startsWith(config.storagePrefix + ':')) throw new Error(`Unprefixed storage key: ${file}: ${match[1]}`);
      }
    }
    const selfHosted = validateSelfHostedConfig(config.selfHosted);
    // A relative manifest is this app's own directory: check its files offline.
    if (selfHosted?.manifestUrl && !selfHosted.baseUrl && !/^[a-z][a-z0-9+.-]*:|^\/\//i.test(selfHosted.manifestUrl)) {
      const manifest = path.resolve(appRoot, selfHosted.manifestUrl);
      if (path.basename(manifest) !== 'index.json' || !manifest.startsWith(appRoot + path.sep)) throw new Error('selfHosted manifestUrl must name an index.json inside the app.');
      await checkSelfHosted(path.dirname(manifest));
    }
    if (!html.includes('script-src') || /script-src[^;"']*'unsafe-inline'/.test(html)) throw new Error('Expected a self-only script CSP.');
    const reports = config.feedback?.problemReports;
    if (reports) {
      const { relay } = validateProblemReports(reports), sources = /connect-src([^;"]*)/.exec(html)?.[1].trim().split(/\s+/) ?? [];
      if (!sources.some(source => [relay, 'https:', '*'].includes(source))) throw new Error(`Problem reports need connect-src ${relay} in the page CSP.`);
    }
    if (!html.includes('fragment-kit') && (!html.includes(config.docs) || !html.includes(config.gallery))) throw new Error('Missing kit shell or Docs/Gallery links.');
    if (config.sandboxBootstrapHash) {
      const { SANDBOX_BOOTSTRAP } = await import(pathToSDK(root));
      const expected = 'sha256-' + createHash('sha256').update(SANDBOX_BOOTSTRAP).digest('base64');
      if (config.sandboxBootstrapHash !== expected || !html.includes(expected)) throw new Error('SDK sandbox CSP hash mismatch.');
    }
    if (config.sandboxDomBootstrapHash) {
      const { DOM_SANDBOX_BOOTSTRAP } = await import(pathToSDK(root, '0.6.0'));
      const expected = 'sha256-' + createHash('sha256').update(DOM_SANDBOX_BOOTSTRAP).digest('base64');
      if (config.sandboxDomBootstrapHash !== expected || !html.includes(expected)) throw new Error('SDK DOM sandbox CSP hash mismatch.');
    }
  }
  console.log('Static checks and vendor integrity passed.');
}
/** `node --check` on every script, a few processes at a time. */
async function checkSyntax(files) {
  const queue = [...files], run = promisify(execFile);
  const worker = async () => {
    while (queue.length) {
      const file = queue.shift();
      try { await run(process.execPath, ['--check', file]); }
      catch (error) { queue.length = 0; throw new Error(error.stderr || error.message); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, os.availableParallelism()) }, worker));
}
function pathToSDK(root, version = '0.4.0') { return new URL('file://' + path.join(root, `vendor/hashbin-sdk-v${version}.mjs`)).href; }
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = args();
  check({ ...(options.root ? { root: path.resolve(options.root) } : {}), appConfig: options.config,withoutBrowserEngine:Boolean(options['without-browser-engine']) }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
