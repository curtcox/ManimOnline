import { test, expect } from '@playwright/test';
import { adapter, clickControl, ready } from './adapter.js';

// Named documents against the fake devicebasedauth.org frame and fake HashBin (see services.spec.js).
const FAKE = 'http://127.0.0.1:8001', FRAME_HOST = new URL(FAKE).host;
test.skip(() => Boolean(process.env.FRAGMENT_KIT_CONTRACT_CONFIG || process.env.FRAGMENT_KIT_BASE_URL), 'Standalone named-document contracts run against the loopback demo');
const fakeFrame = page => page.frames().find(frame => frame.url().startsWith(FAKE));
const list = (...items) => ['# Groceries', ...items.map(item => `- [ ] ${item}`)].join('\n') + '\n';

async function setUp(page, context) {
  const external = [];
  await context.route(/^https:/, route => { external.push(route.request().url()); return route.abort(); });
  // Saved versions are read back from 256t.us by CID.
  await context.route('https://256t.us/**', async route => {
    const cid = new URL(route.request().url()).pathname.slice(1);
    const data = await fakeFrame(page)?.evaluate(id => { const item = window.fakeServices['hashbin.org'].content.get(id); return item && [...item.data]; }, cid);
    return data ? route.fulfill({ body: Buffer.from(data), headers: { 'access-control-allow-origin': '*' } }) : route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' } });
  });
  return external;
}
async function open(page) { await clickControl(page, '#named-open'); return page.getByRole('dialog', { name: 'Named notes' }); }
/** The dialog, and the More drawer it was opened from: the editor behind them is inert. */
async function closeAll(page, dialog) { await dialog.getByRole('button', { name: 'Close' }).click(); await page.locator('dialog[open] .fk-close').click(); await expect(page.locator('dialog[open]')).toHaveCount(0); }
async function approve(page) {
  await page.getByRole('dialog', { name: 'Connect services' }).getByRole('button', { name: 'Allow and connect' }).click();
  await page.frameLocator(`iframe[title="${FRAME_HOST}"]`).getByRole('button', { name: 'Approve (fake)' }).click();
}
/** Another device or account saves `src` under the name. */
const elsewhere = (page, name, src, by = null) => page.evaluate(async src => { const { computeCID } = await import('./vendor/fragment-kit-v0.12.1/src/index.js'); const { urlState } = await import('./config.js'); const text = urlState.documents.serialize({ src, notes: { theme: 'paper' } }); return { cid: await computeCID(text), text }; }, src)
  .then(({ cid, text }) => fakeFrame(page).evaluate(({ name, cid, text, by }) => { const bin = window.fakeServices['hashbin.org']; bin.content.set(cid, { data: new TextEncoder().encode(text), months: 1 }); bin.move(name, cid, by); }, { name, cid, text, by }));
async function create(page, src) {
  await ready(page); await adapter.edit(page, src);
  const dialog = await open(page);
  await dialog.getByLabel('Name of the note').fill('Groceries');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await approve(page);
  await dialog.getByRole('button', { name: /^Create \/groceries for \$0\.14$/ }).click();
  await expect(dialog.getByRole('status').first()).toHaveText('Created /groceries and saved it.');
  return dialog;
}

test('a name is created once confirmed, and loads after a reload without approving again', async ({ page, context }) => {
  const external = await setUp(page, context), dialog = await create(page, list('Milk', 'Eggs', 'Bread'));
  await expect(dialog.getByText('Open now: /groceries. No unsaved changes.')).toBeVisible();
  await closeAll(page, dialog);
  await adapter.edit(page, list('Milk', 'Eggs', 'Bread', 'Tea'));
  await open(page);
  await expect(dialog.getByText('You have changes that are not saved.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Load', exact: true }).click();
  await dialog.getByRole('button', { name: 'Load anyway' }).click();
  await expect(dialog.getByRole('status').first()).toContainText('Loaded /groceries');
  expect((await adapter.getDocument(page)).src).toBe(list('Milk', 'Eggs', 'Bread'));
  await page.reload(); await page.locator(adapter.ready).waitFor();
  await open(page);
  await expect(dialog.getByText('Open now: /groceries. No unsaved changes.')).toBeVisible();
  expect(external).toEqual([]);
});

test('a save that meets another one is combined, and an alert says what came in', async ({ page, context }) => {
  await setUp(page, context); const dialog = await create(page, list('Milk', 'Eggs', 'Bread'));
  await elsewhere(page, 'groceries', list('Milk', 'Eggs', 'Bread', '<img src=x onerror="window.__xss=1">'), '<b>Ben</b>');
  await closeAll(page, dialog);
  await adapter.edit(page, list('Oat milk', 'Eggs', 'Bread'));
  await open(page);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  const alert = page.getByRole('alertdialog', { name: '/groceries had changed' });
  await expect(alert).toContainText('“<b>Ben</b>” saved /groceries');
  await expect(alert.getByRole('list', { name: 'What came in' })).toHaveText('Added: - [ ] <img src=x onerror="window.__xss=1">');
  expect(await alert.locator('img, b').count()).toBe(0);
  await alert.getByRole('button', { name: 'OK' }).click();
  await expect(alert).toHaveCount(0);
  const merged = list('Oat milk', 'Eggs', 'Bread', '<img src=x onerror="window.__xss=1">');
  expect((await adapter.getDocument(page)).src).toBe(merged);
  expect(await fakeFrame(page).evaluate(() => { const bin = window.fakeServices['hashbin.org']; return JSON.parse(new TextDecoder().decode(bin.content.get(bin.aliases.get('groceries').cid).data)).src; })).toBe(merged);
  expect(await page.evaluate(() => window.__xss ?? null)).toBeNull();
});

for (const [choice, expected] of [['Keep mine', 'Oat milk'], ['Keep theirs', 'Goat milk'], ['Edit by hand…', 'Any milk']]) {
  test(`changes that clash wait for a choice: ${choice}`, async ({ page, context }) => {
    await setUp(page, context); const dialog = await create(page, list('Milk', 'Eggs', 'Bread'));
    await elsewhere(page, 'groceries', list('Goat milk', 'Eggs', 'Bread', 'Tea'));
    const name = () => fakeFrame(page).evaluate(() => { const bin = window.fakeServices['hashbin.org']; return JSON.parse(new TextDecoder().decode(bin.content.get(bin.aliases.get('groceries').cid).data)).src; });
    await closeAll(page, dialog);
    await adapter.edit(page, list('Oat milk', 'Eggs', 'Bread'));
    await open(page);
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    const alert = page.getByRole('alertdialog', { name: '/groceries needs you to choose' });
    await expect(alert.getByLabel('Yours')).toHaveText('- [ ] Oat milk');
    await expect(alert.getByLabel('Theirs')).toHaveText('- [ ] Goat milk');
    await alert.getByRole('button', { name: 'Not now' }).click();
    expect(await name()).toBe(list('Goat milk', 'Eggs', 'Bread', 'Tea'));
    expect((await adapter.getDocument(page)).src).toBe(list('Oat milk', 'Eggs', 'Bread'));
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await alert.getByRole('button', { name: choice }).click();
    if (choice.startsWith('Edit')) {
      await expect(alert.getByLabel('Combined text')).toHaveValue(list('Oat milk', 'Goat milk', 'Eggs', 'Bread', 'Tea'));
      await alert.getByLabel('Combined text').fill(list('Any milk', 'Eggs', 'Bread', 'Tea'));
      await alert.getByRole('button', { name: 'Save to /groceries' }).click();
    }
    await expect(dialog.getByText('Open now: /groceries. No unsaved changes.')).toBeVisible();
    expect((await adapter.getDocument(page)).src).toBe(list(expected, 'Eggs', 'Bread', 'Tea'));
    expect(await name()).toBe(list(expected, 'Eggs', 'Bread', 'Tea'));
  });
}

test('links to a name and invitations wait for a click; the code is shown but never in the link', async ({ page, context }) => {
  const external = await setUp(page, context);
  await ready(page, './#n1.groceries');
  const dialog = page.getByRole('dialog', { name: 'Named notes' });
  await expect(dialog.getByRole('status').first()).toHaveText('Choose Load to open /groceries from your account.');
  await page.waitForTimeout(300);
  expect([external, await page.locator('iframe').count()]).toEqual([[], 0]);
});

test('an owner invites someone, sees them and removes them', async ({ page, context }) => {
  await setUp(page, context); const dialog = await create(page, list('Milk', 'Eggs', 'Bread'));
  await dialog.getByText('Share, people and earlier versions').click();
  await dialog.getByRole('button', { name: 'Show people and versions' }).click();
  await expect(dialog.getByText('Only your account can open it.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Invite someone…' }).click();
  const link = await dialog.getByLabel('Invitation link').inputValue(), code = await dialog.getByLabel('Code', { exact: true }).inputValue();
  expect(link).toMatch(/#n1\.groceries~/); expect(link).not.toContain(code);
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain(code);
  await fakeFrame(page).evaluate(() => { window.fakeServices['hashbin.org'].aliases.get('groceries').members.push({ id: 'mem_0000000000000001', label: '<i>Ben</i>' }); });
  await dialog.getByRole('button', { name: 'Show people and versions' }).click();
  await expect(dialog.getByRole('list', { name: 'People' })).toContainText('<i>Ben</i>');
  await dialog.getByRole('button', { name: 'Remove <i>Ben</i>' }).click();
  await dialog.getByRole('group', { name: 'Confirm' }).getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(dialog.getByText('Only your account can open it.')).toBeVisible();
});

test('someone invited joins with the code and gets the document', async ({ page, context }) => {
  await setUp(page, context); const dialog = await create(page, list('Milk', 'Eggs', 'Bread'));
  // Someone else's name, offered to this account.
  const invite = `${'i'.repeat(16)}.${'s'.repeat(40)}`;
  await fakeFrame(page).evaluate(invite => { const bin = window.fakeServices['hashbin.org'], mine = bin.aliases.get('groceries'); bin.world.invites.set(invite, { name: 'presents', code: 'AB2CD-EF3GH', tries: 5, item: { ...mine, owner: 'ann', members: [], log: [{ cid: mine.cid, at: '2026-12-07T00:00:00.000Z', by: 'ann' }] } }); }, invite);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await page.evaluate(invite => { location.hash = `n1.presents~${invite}`; }, invite);
  await expect(dialog.getByText('You were invited')).toBeVisible();
  await dialog.getByLabel('Code you were given').fill('nope');
  await dialog.getByLabel('Your name, as the others will see it').fill('Ben');
  await dialog.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(dialog.getByRole('status').first()).toContainText('did not accept that code');
  await dialog.getByLabel('Code you were given').fill('ab2cd ef3gh');
  await dialog.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(dialog.getByText('Open now: /presents, shared with you. No unsaved changes.')).toBeVisible();
  expect((await adapter.getDocument(page)).src).toBe(list('Milk', 'Eggs', 'Bread'));
});
