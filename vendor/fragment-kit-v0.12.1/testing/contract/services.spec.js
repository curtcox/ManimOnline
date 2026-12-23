import { test, expect } from '@playwright/test';
import { adapter, ready } from './adapter.js';

// Standalone kit contracts for src/connect against the fake devicebasedauth.org frame
// on a second loopback origin (http://127.0.0.1:8001) and fake cronly/subetha services.
const FAKE = 'http://127.0.0.1:8001';
// The frame dialog and consent name the configured frame's host.
const FRAME_HOST = new URL(FAKE).host;
const LIVE = ['https://devicebasedauth.org', 'https://cronly.org', 'https://subetha.us'];
test.skip(() => Boolean(process.env.FRAGMENT_KIT_CONTRACT_CONFIG || process.env.FRAGMENT_KIT_BASE_URL), 'Standalone services contracts run against the loopback demo');

async function instrument(page, context) {
  const live = [];
  for (const origin of LIVE) await context.route(origin + '/**', route => { live.push(route.request().url()); return route.abort(); });
  // Records every prompt, push subscription and message the app origin receives on a MessagePort.
  await page.addInitScript(() => {
    window.__probe = { permission: 0, subscribe: 0, port: [] };
    if (window.Notification) { const original = Notification.requestPermission.bind(Notification); Notification.requestPermission = (...a) => { window.__probe.permission++; return original(...a); }; }
    if (window.PushManager) { const original = PushManager.prototype.subscribe; PushManager.prototype.subscribe = function (...a) { window.__probe.subscribe++; return original.apply(this, a); }; }
    const descriptor = Object.getOwnPropertyDescriptor(MessagePort.prototype, 'onmessage');
    Object.defineProperty(MessagePort.prototype, 'onmessage', { configurable: true, get: descriptor.get, set(handler) {
      descriptor.set.call(this, event => { try { window.__probe.port.push(JSON.stringify(event.data, (k, v) => v instanceof Uint8Array ? new TextDecoder().decode(v) : v)); } catch {} return handler?.(event); });
    } });
  });
  const requests = [];
  page.on('request', request => requests.push(request.url()));
  return { live, requests };
}
const fakeFrame = page => page.frames().find(frame => frame.url().startsWith(FAKE + '/testing/fixtures/fake-dba/frame/v1/'));

test('loading links makes no service request and creates no frame, prompt or push subscription', async ({ page, context }) => {
  const probe = await instrument(page, context);
  await ready(page);
  const link = await adapter.build(page, { src: 'cronly job: nightly\nsubetha topic: inbox', notes: { theme: 'mint' } });
  await ready(page, link);
  await ready(page, './#example=welcome');
  await adapter.openMore(page);
  await page.locator('#services-open').click();
  await expect(page.getByRole('button', { name: 'Connect services…' })).toBeVisible();
  await page.waitForTimeout(300);
  expect(probe.live).toEqual([]);
  expect(probe.requests.filter(url => url.startsWith(FAKE))).toEqual([]);
  expect(await page.locator('iframe').count()).toBe(0);
  expect(await page.evaluate(() => ({ ...window.__probe, port: window.__probe.port.length, permission: window.__probe.permission, state: window.Notification?.permission ?? 'unsupported' }))).toMatchObject({ permission: 0, subscribe: 0, port: 0 });
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.includes('services')))).toEqual([]);
});

test('connect, jobs, results and messages go through the frame; no credential reaches the app', async ({ page, context }) => {
  const probe = await instrument(page, context);
  const errors = []; page.on('console', message => errors.push(message.text()));
  await ready(page);
  await adapter.openMore(page);
  await page.locator('#services-open').click();
  const services = page.getByRole('dialog', { name: 'Services' });
  await expect(services.getByRole('button', { name: 'Connect services…' })).toHaveCSS('min-height', '44px');
  await services.getByRole('button', { name: 'Connect services…' }).click();
  const consent = page.getByRole('dialog', { name: 'Connect services' });
  await expect(consent).toContainText('https://cronly.org');
  await expect(consent).toContainText('https://subetha.us');
  await expect(consent).toContainText('jobs named fragment-notes--…');
  await expect(consent).toContainText('Requests go through http://127.0.0.1:8001');
  await consent.getByRole('button', { name: 'Allow and connect' }).click();
  const frame = page.frameLocator(`iframe[title="${FRAME_HOST}"]`);
  await expect(frame.getByText('http://127.0.0.1:8000 asks to use cronly and subetha')).toBeVisible();
  await frame.getByRole('button', { name: 'Approve (fake)' }).click();
  await expect(services.getByText(`Connected through ${FRAME_HOST}.`)).toBeVisible();

  const jobs = services.locator('.fk-connect-jobs'), jobStatus = jobs.locator('.fk-connect-status').last();
  await jobs.getByLabel('Action name').fill('ping');
  await jobs.getByLabel('Action URL').fill('https://example.com/ping');
  await jobs.getByRole('button', { name: 'Save action', exact: true }).click();
  await jobs.getByRole('button', { name: /^Confirm save action \(up to \$0\.001000\)$/ }).click();
  await expect(jobStatus).toHaveText('Done.');
  await jobs.getByLabel('Job name').fill('nightly');
  await jobs.getByLabel('Schedule (cron)').fill('0 9 * * 1');
  await jobs.getByRole('button', { name: 'Explain schedule' }).click();
  await expect(jobs.locator('.fk-connect-explanation')).toContainText('0 9 * * 1');
  await jobs.getByRole('button', { name: 'Save job', exact: true }).click();
  await jobs.getByRole('button', { name: /^Confirm save job/ }).click();
  await expect(jobs.getByLabel('Jobs list')).toContainText('nightly — 0 9 * * 1 (UTC)');
  await fakeFrame(page).evaluate(() => { window.fakeServices['cronly.org'].output = '<img src=x onerror="parent.__xss=1">https://evil.example/'; });
  await jobs.getByRole('button', { name: 'Run now', exact: true }).click();
  await jobs.getByRole('button', { name: /^Confirm run now/ }).click();
  await jobs.getByRole('button', { name: /^View result of run/ }).first().click();
  await expect(jobs.getByLabel('Run result')).toContainText('<img src=x onerror="parent.__xss=1">');
  expect(await jobs.locator('img, a').count()).toBe(0);

  const messages = services.locator('.fk-connect-messages');
  await messages.getByRole('button', { name: 'Listen', exact: true }).click();
  await expect(messages.getByRole('button', { name: 'Stop listening' })).toBeVisible();
  await messages.getByLabel('Message text').fill('hello from the app');
  await messages.getByRole('button', { name: 'Send', exact: true }).click();
  await messages.getByRole('button', { name: /^Confirm send/ }).click();
  await expect(messages.getByLabel('Inbox')).toContainText('hello from the app');
  await fakeFrame(page).evaluate(() => window.fakeServices['subetha.us'].publish('@alice/fragment-notes_inbox', { title: '<b>bold</b>', message: '<script>parent.__xss=2</script>', click: 'https://evil.example/' }));
  await expect(messages.getByLabel('Inbox')).toContainText('<script>parent.__xss=2</script>');
  expect(await messages.locator('b, script, a').count()).toBe(0);
  await messages.getByRole('button', { name: 'Stop listening' }).click();

  const credential = await fakeFrame(page).evaluate(() => window.fakeCore.credential);
  expect(credential).toMatch(/^fake-dba-credential-/);
  const app = await page.evaluate(() => ({ storage: JSON.stringify({ ...localStorage, ...sessionStorage }), html: document.documentElement.outerHTML, port: window.__probe.port.join('\n'), xss: window.__xss ?? null, url: location.href }));
  for (const value of [app.storage, app.html, app.port, app.url, errors.join('\n')]) { expect(value).not.toContain(credential); expect(value).not.toContain('fake-dpop-proof'); }
  expect(app.port).toContain('hello from the app');
  expect(app.xss).toBeNull();
  expect(probe.live).toEqual([]);
  expect(probe.requests.filter(url => /cronly|subetha|devicebasedauth/.test(new URL(url).hostname))).toEqual([]);
  expect(Object.keys(JSON.parse(app.storage)).filter(k => /services/.test(k)).every(k => k.startsWith('fragment-notes:services:'))).toBe(true);
});

test('a subetha account without a handle shows a link to choose one', async ({ page, context }) => {
  const probe = await instrument(page, context);
  await ready(page);
  await adapter.openMore(page);
  await page.locator('#services-open').click();
  const services = page.getByRole('dialog', { name: 'Services' });
  await services.getByRole('button', { name: 'Connect services…' }).click();
  await page.getByRole('dialog', { name: 'Connect services' }).getByRole('button', { name: 'Allow and connect' }).click();
  await page.frameLocator(`iframe[title="${FRAME_HOST}"]`).getByRole('button', { name: 'Approve (fake)' }).click();
  await expect(services.getByText(`Connected through ${FRAME_HOST}.`)).toBeVisible();
  await fakeFrame(page).evaluate(() => { window.fakeServices['subetha.us'].account.handle = null; });
  const messages = services.locator('.fk-connect-messages');
  await messages.getByRole('button', { name: 'Catch up' }).click();
  const status = messages.locator('.fk-connect-status').last();
  await expect(status).toContainText('Your subetha account has no handle yet. Choose one on subetha.us');
  const popup = context.waitForEvent('page');
  await status.getByRole('button', { name: 'Open subetha.us to choose a handle' }).click();
  await popup;
  // The click opens subetha's own console (intercepted here, so nothing leaves the machine).
  await expect.poll(() => probe.live).toEqual(['https://subetha.us/console/']);
  await fakeFrame(page).evaluate(() => { window.fakeServices['subetha.us'].account.handle = 'alice'; });
  await messages.getByRole('button', { name: 'Catch up' }).click();
  await expect(status).toHaveText('0 new messages.');
});

test('a paid call a gate holds waits under "Waiting for approval", with no message text stored', async ({ page, context }) => {
  const probe = await instrument(page, context);
  await ready(page);
  await adapter.openMore(page);
  await page.locator('#services-open').click();
  const services = page.getByRole('dialog', { name: 'Services' });
  await services.getByRole('button', { name: 'Connect services…' }).click();
  await page.getByRole('dialog', { name: 'Connect services' }).getByRole('button', { name: 'Allow and connect' }).click();
  await page.frameLocator(`iframe[title="${FRAME_HOST}"]`).getByRole('button', { name: 'Approve (fake)' }).click();
  await expect(services.getByText(`Connected through ${FRAME_HOST}.`)).toBeVisible();
  const waiting = services.getByRole('region', { name: 'Waiting for approval' });
  await expect(waiting).toBeHidden();
  const messages = services.locator('.fk-connect-messages'), status = messages.locator('.fk-connect-status').last();
  const sendHeld = async text => {
    await messages.getByLabel('Message text').fill(text);
    await messages.getByRole('button', { name: 'Send', exact: true }).click();
    const confirm = messages.getByRole('button', { name: /^Confirm send/ });
    await expect(confirm).toBeVisible();
    // Hold the send itself, not its price quote.
    await fakeFrame(page).evaluate(() => window.fakeCore.holdNext({ missing: '2 of 3 approvals' }));
    await confirm.click();
    await expect(status).toHaveText(`Waiting for approval on ${FRAME_HOST}. See "Waiting for approval".`);
  };
  await sendHeld('secret plans for the party');
  // Frame 1.4 sends the summary of what is missing only with gate_status.
  await expect(waiting.getByRole('listitem')).toHaveText(/^subetha send — inbox — waiting for approval — up to \$0\.000500 held Cancel$/);
  await waiting.getByRole('button', { name: 'Check approvals' }).click();
  await expect(waiting.getByRole('listitem')).toHaveText(/^subetha send — inbox — waiting for approval — 2 of 3 approvals — up to \$0\.000500 held Cancel$/);
  await fakeFrame(page).evaluate(() => window.fakeCore.decideGate(window.fakeCore.gates[0], 'denied'));
  await waiting.getByRole('button', { name: 'Check approvals' }).click();
  await expect(waiting.getByRole('listitem')).toHaveText('subetha send — inbox — denied');
  await sendHeld('second note');
  await waiting.getByRole('button', { name: 'Cancel subetha send' }).click();
  await expect(waiting.getByRole('status')).toHaveText('Cancelled; its reserved amount is released.');
  await expect(waiting.getByRole('listitem')).toHaveText(['subetha send — inbox — cancelled', 'subetha send — inbox — denied']);
  expect(await fakeFrame(page).evaluate(() => window.fakeServices['subetha.us'].messages.length)).toBe(0);
  const storage = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  expect(storage).not.toContain('secret plans');
  expect(storage).not.toContain('second note');
  expect(probe.live).toEqual([]);
});

test('an unreachable frame fails visibly with no fallback route', async ({ page, context }) => {
  const probe = await instrument(page, context);
  await ready(page);
  const outcome = await page.evaluate(async () => {
    const { createServices } = await import('./vendor/fragment-kit-v0.12.1/src/connect/index.js');
    const { config } = await import('./config.js');
    const services = await createServices({ config: { ...config, services: { ...config.services, dba: { frame: 'http://127.0.0.1:9/frame/v1/' } } }, frameTimeout: 1500 });
    try { await services.connect({ consented: true }); return 'connected'; } catch (error) { return `${error.code}: ${error.message}`; }
    finally { try { await services.cronly.jobs.list(); } catch (error) { window.__after = error.code; } services.destroy(); }
  });
  expect(outcome).toMatch(/^unavailable: 127\.0\.0\.1:9 did not (load|answer)/);
  expect(await page.evaluate(() => window.__after)).toBe('not_connected');
  expect(probe.live).toEqual([]);
});
