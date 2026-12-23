#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { args, inside } from './lib.mjs';
import { bounded, MAX_BYTES } from '../src/core/bytes.js';
import { cid as parseCid, computeCID } from '../src/core/cid.js';
import { loadContent } from '../src/core/content.js';
import { parseReportBundle, formatReportMarkdown, decodeBase64Bytes } from '../src/feedback/schema.js';

function safeFileSegment(name, fallback) {
  const cleaned = String(name ?? '').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 80);
  return cleaned || fallback;
}

/**
 * Fetch (or read from disk) a CID-verified Fragment Kit report bundle and unpack it
 * into a developer/agent-ready directory with report.md, report.json, console.log,
 * document.json, and decoded screenshot image files.
 */
export async function unpackReport(source, {
  outDir = null,
  fetchSource = globalThis.fetch,
  maxBytes = MAX_BYTES,
} = {}) {
  if (typeof source !== 'string' || !source.trim()) {
    throw new Error('Provide a 256t CID, https://256t.us/<cid> URL, or local .fk-report.json file path.');
  }
  const cidValue = parseCid(source);
  let rawBytes, resolvedCid;
  if (cidValue) {
    rawBytes = await loadContent(cidValue, { maxBytes, fetchSource });
    resolvedCid = cidValue;
  } else {
    rawBytes = bounded(new Uint8Array(await fs.readFile(path.resolve(source))), maxBytes);
    resolvedCid = await computeCID(rawBytes);
  }

  const report = parseReportBundle(rawBytes, { maxBytes });
  const targetDir = path.resolve(outDir ?? `report-${resolvedCid.slice(0, 12)}`);
  await fs.mkdir(targetDir, { recursive: true });

  const files = [];
  const write = async (rel, data) => {
    const dest = inside(targetDir, rel);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, data);
    files.push(rel);
  };

  await write('report.json', rawBytes);

  const screenshotPaths = [];
  if (report.screenshots.length) {
    for (let i = 0; i < report.screenshots.length; i++) {
      const shot = report.screenshots[i];
      const prefix = String(i + 1).padStart(2, '0');
      const rel = `screenshots/${prefix}-${safeFileSegment(shot.name, `${shot.id}.png`)}`;
      await write(rel, decodeBase64Bytes(shot.data));
      screenshotPaths.push(rel);
    }
  }

  if (report.logs.length) {
    const logText = report.logs.map(l => `${l.at} [${l.level.toUpperCase()}]${l.source ? ` [${l.source}]` : ''} ${l.message}`).join('\n') + '\n';
    await write('console.log', logText);
  }

  if (report.document?.included && report.document.envelope) {
    await write('document.json', report.document.envelope);
  }

  const markdown = formatReportMarkdown(report, { cid: resolvedCid, maxLogLines: report.logs.length || 40, screenshotPaths }) + '\n';
  await write('report.md', markdown);

  return { cid: resolvedCid, outDir: targetDir, report, files };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = args();
  const source = options._[0] ?? options.cid ?? options.file;
  if (!source || options.help || options.h) {
    console.log('Usage: node tools/unpack-report.mjs <cid-or-256t-url-or-file> [--out <dir>]');
    process.exit(source ? 0 : 1);
  }
  unpackReport(source, { outDir: options.out }).then(result => {
    console.log(`Unpacked ${result.report.kind} report "${result.report.title || 'Untitled'}"`);
    console.log(`CID: https://256t.us/${result.cid}`);
    console.log(`Directory: ${result.outDir}`);
    for (const f of result.files) console.log(`  - ${f}`);
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
