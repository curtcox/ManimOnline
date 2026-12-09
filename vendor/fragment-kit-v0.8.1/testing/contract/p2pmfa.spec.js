import { test, expect } from '@playwright/test';
import { computeCID } from '../../src/core/cid.js';

// Kit contract for P2PMFA handoffs and the signed-link reader, on a loopback fixture app.
const APP = 'http://127.0.0.1:8000/testing/fixtures/p2pmfa-app/';
const TOKEN = 'P2PMFA-LINK1.' + 'abcDEF012_-'.repeat(4);
test.skip(() => Boolean(process.env.FRAGMENT_KIT_CONTRACT_CONFIG || process.env.FRAGMENT_KIT_BASE_URL), 'Standalone contracts run against the loopback fixtures');

async function open(page, context, hash) {
  const outside = [];
  await context.route(url => !url.href.startsWith('http://127.0.0.1:8000/'), route => { outside.push(route.request().url()); return route.abort(); });
  await page.addInitScript(() => { window.__opened = []; window.open = (...args) => { window.__opened.push(args); return null; }; });
  await page.goto(APP + hash);
  return outside;
}

test('a signed link shows only that it carries a signature; checking and verifying open P2PMFA from a click', async ({ page, context }) => {
  const cid = await computeCID('A document long enough that its CID is a SHA-512 hash, not inline content.');
  const outside = await open(page, context, `#${cid}~${TOKEN}`);
  const notice = page.getByRole('region', { name: 'P2PMFA' });
  await expect(notice).toContainText('This link carries a P2PMFA signature. This app has not checked it; only P2PMFA can verify it.');
  await expect(notice).not.toContainText(/verified/i);
  expect(await page.evaluate(() => window.__opened)).toEqual([]);
  await notice.getByRole('button', { name: 'Verify in P2PMFA' }).click();
  await notice.getByRole('button', { name: 'Check who sent this' }).click();
  expect(await page.evaluate(() => window.__opened)).toEqual([
    [`https://app.p2pmfa.org/#/verify-link?cid=${cid}&token=${TOKEN}`, '_blank', 'noopener,noreferrer'],
    [`https://app.p2pmfa.org/#/check?cid=${cid}`, '_blank', 'noopener,noreferrer'],
  ]);
  await expect(notice.getByRole('status')).toHaveText('Opened app.p2pmfa.org in a new tab.');
  expect(outside).toEqual([]);
});

test('a malformed signature fails visibly and opens no document', async ({ page, context }) => {
  const cid = await computeCID('A document long enough that its CID is a SHA-512 hash, not inline content.');
  const outside = await open(page, context, `#${cid}~P2PMFA-LINK1.%3Cimg%3E`);
  await expect(page.getByRole('alert')).toHaveText('Invalid link signature.');
  await expect(page.locator('#doc')).toHaveText('');
  await expect(page.getByRole('region', { name: 'P2PMFA' })).toHaveCount(0);
  expect(outside).toEqual([]);
});
