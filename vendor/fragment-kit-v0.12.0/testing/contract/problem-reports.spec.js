import { test, expect } from '@playwright/test';
import { adapter, ready, sourceText } from './adapter.js';
import { fakeReportsRelay } from '../fixtures/fake-reports-relay.mjs';

const SECRET = 'sk-planted1234567890abcdef', PRIVATE = 'planted private sentence';
const button = page => page.locator('#problem-report-open');
const dialog = page => page.getByRole('dialog', { name: 'Report a problem' });
const crash = (page, text) => page.evaluate(value => { setTimeout(() => { throw new Error(value); }); }, text);

/** Opens the app as its owner would have set it up, or skips an app that has no such button or allows no relay. */
async function open(context, page, base, { elsewhere = false } = {}) {
  const relay = await fakeReportsRelay(context), here = new URL('./', base).href;
  await adapter.configureProblemReports(context, { ...relay.settings, deployments: [elsewhere ? 'https://original.example/' : here] });
  await ready(page);
  const consumer = Boolean(process.env.FRAGMENT_KIT_CONTRACT_CONFIG);
  test.skip(consumer && !await button(page).count(), 'Consumer has no feedback panel.');
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  test.skip(consumer && !/connect-src[^;]*(?:https:\/\/subetha\.us|https:(?!\/))/.test(csp), 'Consumer does not allow the reports relay.');
  return relay;
}

test('an app without a topic for its address shows no button, and keeps the ordinary bug report', async ({ context, page, baseURL }) => {
  await open(context, page, baseURL, { elsewhere: true });
  await adapter.openMore(page);
  await expect(page.locator('#feedback-open')).toBeVisible();
  await expect(button(page)).toBeHidden();
  await page.keyboard.press('Escape');
  await crash(page, 'Crash in a fork');
  await page.locator('.fk-error-notice').getByRole('button', { name: 'Report this problem' }).click();
  await expect(page.locator('#feedback-dialog')).toBeVisible();
});

test('signed out, the button shows exactly what is sent, and sends nothing before Send', async ({ context, page, baseURL }) => {
  const relay = await open(context, page, baseURL);
  await adapter.openMore(page);
  await button(page).click();
  await expect(dialog(page)).toContainText('Nothing has been sent yet');
  await dialog(page).getByLabel('What went wrong?').fill('The preview is empty');
  expect(relay.requests).toEqual([]);
  const shown = await dialog(page).locator('pre').textContent();
  await dialog(page).getByRole('button', { name: 'Send report' }).click();
  await expect(page.getByRole('dialog', { name: 'Report sent' })).toContainText('The report number is R-');
  expect(relay.reports).toHaveLength(1);
  expect(relay.reports[0].text).toBe(shown);
  expect(relay.reports[0].headers.authorization).toBeUndefined();
  expect(JSON.parse(shown)).toMatchObject({ note: 'The preview is empty', page: new URL(baseURL).pathname });
});

test('an uncaught error offers a report without the document, its address or a secret', async ({ context, page, baseURL }) => {
  const relay = await open(context, page, baseURL);
  await adapter.edit(page, sourceText(PRIVATE));
  await expect.poll(() => new URL(page.url()).hash.length).toBeGreaterThan(1);
  const { hash } = new URL(page.url());
  await crash(page, `Could not read "${PRIVATE}" with api_key=${SECRET}`);
  const notice = page.locator('.fk-error-notice');
  await notice.getByRole('button', { name: 'Report this problem' }).click();
  await expect(notice).toHaveCount(0);
  await dialog(page).getByRole('button', { name: 'Send report' }).click();
  await expect.poll(() => relay.reports.length).toBe(1);
  const [{ text }] = relay.reports, report = JSON.parse(text);
  expect(report.errors).toHaveLength(1);
  expect(report.errors[0].message).toContain('Could not read "[document]"');
  expect(report.steps).toContainEqual(expect.objectContaining({ what: 'failed', detail: { doing: 'Unexpected error' } }));
  for (const planted of [PRIVATE, SECRET, hash.slice(1, 40)]) expect(text).not.toContain(planted);
});

test('closing the report sends nothing', async ({ context, page, baseURL }) => {
  const relay = await open(context, page, baseURL);
  await crash(page, 'Crash the reader keeps');
  await page.locator('.fk-error-notice').getByRole('button', { name: 'Report this problem' }).click();
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(relay.requests).toEqual([]);
});
