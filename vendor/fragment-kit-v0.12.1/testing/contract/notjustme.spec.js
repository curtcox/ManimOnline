import { test, expect } from '@playwright/test';

// Kit contract for services.notjustme against the fake devicebasedauth.org frame (http://127.0.0.1:8001) and fake vault.
const APP = 'http://127.0.0.1:8000/testing/fixtures/notjustme-app/';
const FAKE = 'http://127.0.0.1:8001';
// The frame dialog and consent name the configured frame's host.
const FRAME_HOST = new URL(FAKE).host;
const SECRET = 'sec_00000000000000000001';
test.skip(() => Boolean(process.env.FRAGMENT_KIT_CONTRACT_CONFIG || process.env.FRAGMENT_KIT_BASE_URL), 'Standalone services contracts run against the loopback fixtures');
const fakeFrame = page => page.frames().find(frame => frame.url().startsWith(FAKE + '/testing/fixtures/fake-dba/frame/v1/'));

test('notjustme.us: a drill is asked for, followed and handed off; nothing is revealed or stored on the app origin', async ({ page, context }) => {
  const live = [];
  for (const origin of ['https://devicebasedauth.org', 'https://notjustme.us']) await context.route(origin + '/**', route => { live.push(route.request().url()); return route.abort(); });
  await page.addInitScript(() => { window.__opened = []; window.open = (...args) => { window.__opened.push(args); return null; }; });
  await page.goto(APP);
  const services = page.getByRole('region', { name: 'Services' });
  await services.getByRole('button', { name: 'Connect services…' }).click();
  const consent = page.getByRole('dialog', { name: 'Connect services' });
  await expect(consent).toContainText('https://notjustme.us');
  await expect(consent).toContainText('approving and revealing stay on notjustme.us');
  await expect(consent).toContainText('does not keep a combined monthly limit');
  await consent.getByRole('button', { name: 'Allow and connect' }).click();
  await page.frameLocator(`iframe[title="${FRAME_HOST}"]`).getByRole('button', { name: 'Approve (fake)' }).click();
  await expect(services.getByText(`Connected through ${FRAME_HOST}.`)).toBeVisible();

  const requests = page.getByRole('region', { name: 'Secret requests' }), status = requests.getByRole('status');
  await requests.getByRole('button', { name: 'Start a drill' }).click();
  await expect(status).toContainText('Invalid purpose');
  await requests.getByLabel('Purpose').fill('<b>Quarterly</b> check');
  await requests.getByRole('button', { name: 'Start a drill' }).click();
  await expect(status).toContainText(/Drill started\. Matching number \d{2}/);
  const list = requests.getByRole('list', { name: 'Requests' });
  await expect(list).toContainText(/drill — <b>Quarterly<\/b> check — waiting for approvals — matching number \d{2} — Needs 2 more approvals/);
  expect(await list.locator('b').count()).toBe(0);

  await list.getByRole('button', { name: 'Approve drill on notjustme.us' }).click();
  const opened = await page.evaluate(() => window.__opened);
  expect(opened).toHaveLength(1);
  expect(opened[0][0]).toMatch(new RegExp(`^https://notjustme\\.us/app/#/s/${SECRET}/r/[A-Za-z0-9_-]{43}$`));
  expect(opened[0].slice(1)).toEqual(['_blank', 'noopener,noreferrer']);

  const sent = await fakeFrame(page).evaluate(() => window.fakeServices['notjustme.us'].opened.map(r => ({ kind: r.kind, key: r.key, digest: r.digest })));
  expect(sent).toHaveLength(1);
  expect(sent[0].kind).toBe('drill');
  await fakeFrame(page).evaluate(([id, digest]) => window.fakeServices['notjustme.us'].setState(id, digest, 'rehearsed'), [SECRET, sent[0].digest]);
  await requests.getByRole('button', { name: 'Show requests' }).click();
  await expect(list).toContainText('drill finished — nothing was released');
  await expect(list.getByRole('button')).toHaveCount(0);

  const credential = await fakeFrame(page).evaluate(() => window.fakeCore.credential);
  const app = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }) + document.documentElement.outerHTML + location.href);
  expect(app).not.toContain(credential);
  expect(app).not.toContain(sent[0].key);
  expect(live).toEqual([]);
});
