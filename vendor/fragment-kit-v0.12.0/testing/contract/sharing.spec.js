import { test, expect } from '@playwright/test';
import { adapter, ready, expectSource, expectWrittenURL, sourceText, clickControl } from './adapter.js';

test('share dialog snapshots source, preserves run-on-open, and shortens through the mock provider', async ({ page, context }) => {
  await context.route('https://api.allorigins.win/**', route => route.fulfill({ json: { contents: 'https://is.gd/contract123', status: { http_code: 200 } } }));
  await ready(page); await adapter.edit(page, sourceText('Shared snapshot'));
  await clickControl(page, adapter.share); await expect(page.locator(adapter.shareDialog)).toBeVisible();
  await page.locator('#share-run').uncheck();
  const href = await page.locator(adapter.shareLink).inputValue();
  expect(new URL(href).searchParams.get('run')).toBe('0'); expect(adapter.isWrittenURL ? adapter.isWrittenURL(href) : new URL(href).hash.startsWith('#v1.')).toBe(true);
  await page.getByRole('button', { name: 'Shorten link', exact: true }).click();
  await expect(page.locator(adapter.shareLink)).toHaveValue('https://is.gd/contract123');
  await ready(page, href); await expectSource(page, sourceText('Shared snapshot'));
});
test('shortener failure keeps the source URL ready to copy', async ({ page, context }) => {
  await context.route('https://api.allorigins.win/**', route => route.fulfill({ status: 503, body: 'Unavailable' }));
  await ready(page); await clickControl(page, adapter.share);
  const original = await page.locator(adapter.shareLink).inputValue();
  await page.getByRole('button', { name: 'Shorten link', exact: true }).click();
  await expect(page.locator(adapter.shareDialog)).toContainText('HTTP 503');
  await expect(page.locator(adapter.shareLink)).toHaveValue(original);
});

test('Open with… names the app, what is sent and what stays, then opens a copy in a new tab without running', async ({ page, context }) => {
  test.skip(Boolean(process.env.FRAGMENT_KIT_CONTRACT_CONFIG), 'Reference demo registry');
  await ready(page); await adapter.edit(page, sourceText('Open me elsewhere'));
  await clickControl(page, '#open-with-open');
  const list = page.locator('#open-with-list');
  await expect(list).toContainText('Fragment Notes — localhost:8000/demo/');
  await expect(list).toContainText('Sends: The whole document');
  await expect(list).toContainText('Stays here:');
  await expect(list).toContainText('It opens without running.');
  const [popup] = await Promise.all([context.waitForEvent('page'), page.getByRole('button', { name: 'Open in Fragment Notes at localhost:8000/demo/' }).click()]);
  const url = new URL(popup.url());
  expect(url.origin + url.pathname).toBe('http://localhost:8000/demo/');
  expect(url.searchParams.get('run')).toBe('0');
  expect(url.hash.startsWith('#v1.')).toBe(true);
  await popup.locator(adapter.ready).waitFor();
  await expectSource(popup, 'Open me elsewhere');
  await expect(page.locator('#open-with-status')).toHaveText('Opened Fragment Notes in a new tab.');
});
