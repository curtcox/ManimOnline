#!/usr/bin/env node
// Maintains an app's self-hosted 256t directory: <dir>/<cid> files listed in <dir>/index.json
// (format 256t-self-hosted/v1, read by loadContent and HashBin SDK v0.7.0+).
//   add <cid|256t link>...  list CIDs and download them verified from 256t.us (or --from a mirror/dir)
//   sync                     download any listed CID whose file is missing
//   check                    offline: every listed file matches its CID and nothing else is there
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { args, inside, readJSON, writeJSON } from './lib.mjs';
import { cid as parseCid, cidLength, verify } from '../src/core/cid.js';
import { parseSelfHostedManifest, SELF_HOSTED_FORMAT } from '../src/core/self-hosted.js';
import { MAX_BYTES } from '../src/core/bytes.js';

const MANIFEST = 'index.json';

async function listed(dir) {
  try { return [...parseSelfHostedManifest(await readJSON(path.join(dir, MANIFEST)))]; }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}
async function write(dir, cids) {
  await writeJSON(path.join(dir, MANIFEST), { format: SELF_HOSTED_FORMAT, cids: [...new Set(cids)].sort() });
}
// `from` is a 256t server URL (default https://256t.us) or a local directory of <cid> files.
async function download(dir, cid, { fetchSource = globalThis.fetch, from = 'https://256t.us' } = {}) {
  const length = cidLength(cid);
  if (length > MAX_BYTES) throw new Error(`${cid} is larger than ${MAX_BYTES} bytes.`);
  let content;
  if (/^https?:\/\//.test(from)) {
    const response = await fetchSource(`${from.replace(/\/$/, '')}/${cid}`, { credentials: 'omit', redirect: 'follow' });
    if (!response.ok) throw new Error(`${from} has no ${cid} (HTTP ${response.status}).`);
    content = new Uint8Array(await response.arrayBuffer());
  } else content = await fs.readFile(inside(path.resolve(from), cid));
  if (content.length !== length) throw new Error(`${cid} downloaded with the wrong length.`);
  await verify(cid, content);
  await fs.writeFile(inside(dir, cid), content);
}

/** Lists the CIDs (CIDs or 256t links) and downloads any not yet present. */
export async function add(dir, inputs, options) {
  const cids = inputs.map(input => { const value = parseCid(input); if (!value) throw new Error(`Not a 256t CID or link: ${input}`); return value; });
  await fs.mkdir(dir, { recursive: true });
  const fetched = [];
  // Download before listing, so a failed download never leaves a listed but missing CID.
  for (const cid of new Set(cids)) if (!await fs.stat(inside(dir, cid)).catch(() => null)) { await download(dir, cid, options); fetched.push(cid); }
  await write(dir, [...await listed(dir), ...cids]);
  await check(dir);
  return fetched;
}
/** Downloads listed CIDs whose files are missing. Returns the CIDs fetched. */
export async function sync(dir, options) {
  const fetched = [];
  for (const cid of await listed(dir)) {
    if (await fs.stat(inside(dir, cid)).catch(() => null)) continue;
    await download(dir, cid, options); fetched.push(cid);
  }
  await check(dir);
  return fetched;
}
/** Throws unless every listed CID has a matching file and no unlisted file is present. */
export async function check(dir) {
  const cids = await listed(dir), files = (await fs.readdir(dir).catch(() => [])).filter(name => !name.startsWith('.'));
  for (const cid of cids) {
    const content = await fs.readFile(inside(dir, cid)).catch(() => { throw new Error(`Self-hosted ${cid} is listed but missing. Run sync.`); });
    await verify(cid, content).catch(() => { throw new Error(`Self-hosted ${cid} does not match its CID.`); });
  }
  const extra = files.filter(name => name !== MANIFEST && !cids.includes(name));
  if (extra.length) throw new Error(`Unlisted files in the self-hosted directory: ${extra.join(', ')}`);
  return cids;
}

async function main() {
  const options = args(), [command, ...rest] = options._ ?? [], dir = path.resolve(options.dir ?? '256t');
  const source = options.from ? { from: options.from } : {};
  if (command === 'add' && rest.length) console.log(`Fetched ${(await add(dir, rest, source)).length}; listed ${(await check(dir)).length}.`);
  else if (command === 'sync') console.log(`Fetched ${(await sync(dir, source)).length}; listed ${(await check(dir)).length}.`);
  else if (command === 'check') console.log(`Self-hosted 256t content verified: ${(await check(dir)).length} CIDs.`);
  else throw new Error('Usage: self-host-256t.mjs [--dir 256t] [--from <256t server|dir>] add <cid|link>... | sync | check');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(error => { console.error(error.message); process.exitCode = 1; });
