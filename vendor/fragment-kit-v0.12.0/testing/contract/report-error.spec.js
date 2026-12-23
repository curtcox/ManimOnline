import { test, expect } from '@playwright/test';
import { adapter, ready, sourceText, installHashBinMock, clickControl } from './adapter.js';
import { mockHashBinSDK } from '../fixtures/mock-hashbin.mjs';

const FAULT = 'internal error; reference = abc123';
const hasFeedback = page => page.evaluate(async kitURL => Boolean((await import(kitURL)).showFailure) && Boolean(document.querySelector('#feedback-open')), adapter.kitURL);

async function failSave(page, mode) {
  await clickControl(page, '#hashbin-save');
  await expect(page.locator('#hashbin-confirm')).toBeEnabled();
  await page.evaluate(value => { window.__publishMode = value; }, mode);
  await page.locator('#hashbin-confirm').click();
}

test('a failed save offers a bug report with the error filled in, and sends nothing by itself', async ({ context, page }) => {
  await installHashBinMock(context, mockHashBinSDK);
  await adapter.configureHashBin?.(context, 'test-client');
  await ready(page);
  test.skip(!await hasFeedback(page) || !(await page.locator('#hashbin-save').count()), 'Consumer has no feedback panel or HashBin save.');
  await adapter.edit(page, sourceText('private words'));
  await failSave(page, 'fault');
  const message = page.locator('#hashbin-message');
  await expect(message).toContainText(FAULT);
  const requests = []; page.on('request', request => requests.push(request.url()));
  await message.getByRole('button', { name: 'Report this problem' }).click();
  await expect(page.locator('#feedback-dialog')).toBeVisible();
  await expect(page.locator('#feedback-title')).toHaveValue(`Saving to HashBin: ${FAULT}`);
  await expect(page.locator('#feedback-actual')).toBeVisible();
  expect(await page.locator('#feedback-actual').inputValue()).toContain(`Message: ${FAULT}`);
  await expect(page.locator('#feedback-include-doc')).not.toBeChecked();
  await expect(page.locator('#feedback-logs-preview')).toContainText(FAULT);
  await expect(page.locator('#feedback-status')).toContainText('Nothing is sent until you do');
  expect(requests.filter(url => new URL(url).origin !== new URL(page.url()).origin)).toEqual([]);
});

test('a cancelled save is not offered as a bug', async ({ context, page }) => {
  await installHashBinMock(context, mockHashBinSDK);
  await adapter.configureHashBin?.(context, 'test-client');
  await ready(page);
  test.skip(!await hasFeedback(page) || !(await page.locator('#hashbin-save').count()), 'Consumer has no feedback panel or HashBin save.');
  await failSave(page, 'cancel');
  await expect(page.locator('#hashbin-message')).toContainText('cancelled');
  await expect(page.locator('#hashbin-message').getByRole('button')).toHaveCount(0);
});

test('an uncaught error shows one notice that reports it or goes away', async ({ page }) => {
  await ready(page);
  test.skip(!await hasFeedback(page), 'Consumer has no feedback panel.');
  const crash = text => page.evaluate(value => { setTimeout(() => { throw new Error(value); }); }, text);
  const notice = page.locator('.fk-error-notice');
  await crash('First crash'); await expect(notice).toContainText('First crash');
  await notice.getByRole('button', { name: 'Dismiss' }).click(); await expect(notice).toHaveCount(0);
  await crash('First crash'); await crash('Second crash');
  await expect(notice).toHaveCount(1); await expect(notice).toContainText('Second crash');
  await notice.getByRole('button', { name: 'Report this problem' }).click();
  await expect(page.locator('#feedback-title')).toHaveValue('Unexpected error: Second crash');
  await expect(notice).toHaveCount(0);
});

test('the top bar repeats a status message with a button of its own', async ({ page }) => {
  await ready(page);
  test.skip(!await hasFeedback(page) || !(await page.locator('.fk-status').count()), 'Consumer has no shell status.');
  await page.evaluate(async kitURL => {
    const { showFailure, element } = await import(kitURL);
    const node = element('span', '', { 'data-fk-primary-status': '' });
    document.querySelector('.fk-status').prepend(node);
    showFailure(node, new Error('Disk on fire'), { doing: 'Testing' });
  }, adapter.kitURL);
  const bar = page.locator('.fk-status-summary');
  await expect(bar).toContainText('Disk on fire');
  await bar.getByRole('button', { name: 'Report this problem' }).click();
  await expect(page.locator('#feedback-title')).toHaveValue('Testing: Disk on fire');
});
