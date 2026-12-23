import { test, expect } from '@playwright/test';
import fs from 'node:fs/promises';
import { adapter, ready, expectSource, sourceText, installHashBinMock } from './adapter.js';
import { mockHashBinSDK } from '../fixtures/mock-hashbin.mjs';

// Tiny valid 1x1 PNG buffer for screenshot upload tests.
const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

async function openFeedback(page) {
  await adapter.openMore(page);
  const trigger = page.locator('#feedback-open');
  if (!(await trigger.count())) return false;
  await trigger.click();
  await expect(page.locator('#feedback-dialog')).toBeVisible();
  return true;
}

test('feedback report captures logs, screenshot, and document, round-trips via visible QR sequence, and reproduces document', async ({ page }) => {
  await ready(page);
  const docText = sourceText('Bug repro note #42');
  await adapter.edit(page, docText);
  await page.evaluate(() => console.error('Simulated render crash with Bearer secret_token_123456789012345'));

  const hasFeedback = await openFeedback(page);
  test.skip(!hasFeedback, 'Consumer does not mount feedback panel.');

  await page.locator('#feedback-title').fill('Render crash on note #42');
  await page.locator('#feedback-notes').fill('Clicked preview and saw error.');
  await page.locator('#feedback-shot-upload').setInputFiles({ name: 'bug.png', mimeType: 'image/png', buffer: TINY_PNG });
  await expect(page.locator('#feedback-shots .fk-screenshot-card')).toHaveCount(1);
  await expect(page.locator('#feedback-size')).toContainText('screenshots 1');
  await expect(page.locator('#feedback-size')).toContainText('auto-redacted 1 secret');

  // Toggle visible QR code sequence (with screenshots included) and verify SVG renders.
  await page.locator('#feedback-qr-toggle').click();
  await expect(page.locator('#feedback-qr-area')).toBeVisible();
  const includeShots = page.locator('#feedback-qr-include-shots');
  if (!(await includeShots.isChecked())) await includeShots.check();
  await expect(page.locator('#feedback-qr-area .fk-qr svg')).toBeVisible();
  await expect(page.locator('#feedback-qr-area .fk-qr-frame-label')).toContainText('Frame 1 of');

  // Download exact JSON bundle and verify its contents & redaction.
  const [downloadEvent] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#feedback-download').click(),
  ]);
  const downloadedPath = await downloadEvent.path();
  const downloadedJson = await fs.readFile(downloadedPath, 'utf8');
  const parsed = JSON.parse(downloadedJson);
  expect(parsed.format).toBe('fragment-kit-report');
  expect(parsed.title).toBe('Render crash on note #42');
  expect(parsed.screenshots).toHaveLength(1);
  expect(downloadedJson).not.toContain('secret_token_123456789012345');
  expect(parsed.logs.some(l => l.message.includes('Simulated render crash'))).toBe(true);

  // Encode the exact same JSON into QR sequence frames in-page and feed every frame into Report Viewer!
  const frames = await page.evaluate(async ({ kitURL, payload }) => {
    const kit = await import(kitURL);
    const seq = await kit.encodeQrSequence(payload, { preset: 'easy' });
    return { cid: seq.cid, frames: [...seq.frames] };
  }, { kitURL: adapter.kitURL, payload: downloadedJson });
  expect(frames.frames.length).toBeGreaterThanOrEqual(2);

  // Change the editor text so we can prove "Open captured document in app" restores the reported doc.
  await page.locator('#feedback-open-viewer').click();
  await expect(page.locator('#feedback-viewer-dialog')).toBeVisible();

  await page.locator('#feedback-viewer-dialog details summary').click();
  for (const frame of frames.frames) {
    await page.locator('#feedback-viewer-paste').fill(frame);
    await page.locator('#feedback-viewer-load-paste').click();
  }
  await expect(page.locator('#feedback-viewer-output')).toContainText('Render crash on note #42');
  await expect(page.locator('#feedback-viewer-output')).toContainText(frames.cid);
  await expect(page.locator('#feedback-viewer-output img')).toHaveCount(1);

  // Close viewer, alter editor, reopen viewer via JSON file upload, and reproduce the document.
  await page.locator('#feedback-viewer-dialog .fk-close').click();
  await adapter.edit(page, sourceText('Different text'));
  await expectSource(page, sourceText('Different text'));

  await openFeedback(page);
  await page.locator('#feedback-open-viewer').click();
  await page.locator('#feedback-viewer-file').setInputFiles(downloadedPath);
  await expect(page.locator('#feedback-viewer-open-doc')).toBeVisible();
  await page.locator('#feedback-viewer-open-doc').click();
  await expectSource(page, docText);
});

test('feedback publishes as detached report to HashBin without replacing editor URL', async ({ context, page }) => {
  await adapter.configureHashBin(context, 'test-client-id');
  await installHashBinMock(context, mockHashBinSDK);
  await ready(page);
  await adapter.edit(page, sourceText('Keep my editor state'));

  const hasFeedback = await openFeedback(page);
  test.skip(!hasFeedback, 'Consumer does not mount feedback panel.');

  await page.locator('#feedback-title').fill('Feature: add export shortcut');
  await page.locator('#feedback-kind-feature').check();
  await page.locator('#feedback-notes').fill('Keyboard shortcut for export.');

  // Step 1 prepares bytes & initializes SDK; Step 2 clicks synchronously to publish.
  const publishBtn = page.locator('#feedback-publish');
  await expect(publishBtn).toBeEnabled();
  await publishBtn.click();
  await expect(publishBtn).toHaveText('Approve on HashBin');
  // §10.1: who can read the report, and what it holds, is said before it is published.
  await expect(page.locator('#feedback-status')).toContainText('Anyone with the 256t link or CID can read the whole report');
  await publishBtn.click();

  await expect(page.locator('#feedback-published a')).toHaveAttribute('href', /^https:\/\/256t\.us\/[\w-]{8,94}$/);
  // Editor document URL must remain untouched (not replaced with the report CID).
  expect(page.url()).not.toContain('256t.us');
  await expectSource(page, sourceText('Keep my editor state'));
});

test('opt-in AI feedback assistant supports paste-handoff Q&A, log pruning review, explicit apply, and undo', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    console.debug('noise line 1');
    console.debug('noise line 2');
    console.error('Critical layout exception');
  });

  const hasFeedback = await openFeedback(page);
  test.skip(!hasFeedback, 'Consumer does not mount feedback panel.');
  const aiModelPicker = page.locator('#feedback-ai-model');
  test.skip(!(await aiModelPicker.count()), 'AI feedback assistant not enabled.');

  await page.locator('#feedback-title').fill('Rough bug');
  await page.locator('#feedback-notes').fill('Something went wrong for bob@private.example.');
  await aiModelPicker.selectOption('paste:chat');

  // Step 1: Completeness analysis via paste handoff.
  await page.locator('#feedback-ai-analyze').click();
  await expect(page.locator('#feedback-ai-status')).toContainText('Prompt ready');
  await page.locator('#feedback-ai-paste-reply').fill(JSON.stringify({
    completeness: 'needs-info',
    missingContext: ['Steps to reproduce'],
    questions: [{ id: 'q1', question: 'What action triggered the error?', reason: 'Needed for repro' }],
    privacyWarnings: [{ location: 'notes', excerpt: 'bob@private.example', reason: 'Personal email' }],
  }));
  await page.locator('#feedback-ai-review-paste').click();
  await expect(page.locator('#feedback-ai-qa')).toContainText('What action triggered the error?');
  await page.locator('#feedback-ai-qa textarea').fill('Resized the split pane.');

  // Step 2: Optimize & prune via paste handoff.
  const logsCount = await page.evaluate(() => {
    const pre = document.getElementById('feedback-logs-preview').textContent.trim();
    return pre ? pre.split('\n').length : 0;
  });
  const errorIdx = await page.evaluate(() => {
    const lines = document.getElementById('feedback-logs-preview').textContent.trim().split('\n');
    return lines.findIndex(l => l.includes('Critical layout exception'));
  });
  expect(logsCount).toBeGreaterThanOrEqual(3);
  expect(errorIdx).toBeGreaterThanOrEqual(0);

  await page.locator('#feedback-ai-optimize').click();
  await page.locator('#feedback-ai-paste-reply').fill(JSON.stringify({
    title: 'Critical layout exception when resizing split pane',
    summary: 'Resizing the split pane triggers a layout exception.',
    notes: 'Resized the split pane and hit a layout error for bob@private.example.',
    details: { stepsToReproduce: '1. Resize split pane', expected: 'Smooth resize', actual: 'Exception logged' },
    keepLogIndices: [errorIdx],
    prunedReason: 'Dropped debug noise.',
    redactions: ['bob@private.example'],
  }));
  await page.locator('#feedback-ai-review-paste').click();
  await expect(page.locator('#feedback-ai-proposal')).toContainText('Critical layout exception when resizing split pane');

  // Original title is unchanged until explicit apply.
  await expect(page.locator('#feedback-title')).toHaveValue('Rough bug');

  await page.locator('#feedback-ai-apply').click();
  await expect(page.locator('#feedback-title')).toHaveValue('Critical layout exception when resizing split pane');
  await expect(page.locator('#feedback-notes')).not.toHaveValue(/bob@private\.example/);
  await expect(page.locator('#feedback-logs-preview')).not.toContainText('noise line 1');
  await expect(page.locator('#feedback-logs-preview')).toContainText('Critical layout exception');

  // Undo restores original draft cleanly.
  await page.locator('#feedback-ai-undo').click();
  await expect(page.locator('#feedback-title')).toHaveValue('Rough bug');
});

test('feedback supports ZIP archive download, screenshot redaction/annotation, and direct ?report=<cid> viewer link', async ({ page, context }) => {
  await ready(page);
  await adapter.edit(page, sourceText('Annotate & ZIP note'));
  await page.evaluate(() => console.error('Logged error for ZIP'));

  const hasFeedback = await openFeedback(page);
  test.skip(!hasFeedback, 'Consumer does not mount feedback panel.');

  await page.locator('#feedback-title').fill('ZIP and redaction test');
  await page.locator('#feedback-notes').fill('Testing ZIP export and screenshot redaction.');
  await page.locator('#feedback-shot-upload').setInputFiles({ name: 'sensitive.png', mimeType: 'image/png', buffer: TINY_PNG });
  await expect(page.locator('#feedback-shots .fk-screenshot-card')).toHaveCount(1);

  // Open screenshot annotator, drag a blackout box, and save.
  await page.locator('#feedback-shots .fk-screenshot-annotate').click();
  await expect(page.locator('#feedback-annotate-dialog')).toBeVisible();
  const canvas = page.locator('#feedback-annotate-dialog .fk-annotate-canvas');
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + 1, box.y + 1);
  await page.mouse.down();
  await page.mouse.move(box.x + Math.max(8, box.width - 1), box.y + Math.max(8, box.height - 1));
  await page.mouse.up();
  await page.locator('#feedback-annotate-save').click();
  await expect(page.locator('#feedback-annotate-dialog')).toBeHidden();

  // Download ZIP archive and check PKZIP signature and contents.
  const [zipDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#feedback-download-zip').click(),
  ]);
  expect(zipDownload.suggestedFilename()).toMatch(/\.fk-report\.zip$/);
  const zipBytes = await fs.readFile(await zipDownload.path());
  expect(zipBytes.readUInt32LE(0)).toBe(0x04034b50);
  expect(zipBytes.includes(Buffer.from('report.md'))).toBe(true);
  expect(zipBytes.includes(Buffer.from('report.json'))).toBe(true);
  expect(zipBytes.includes(Buffer.from('console.log'))).toBe(true);

  // Also download JSON to serve over mocked 256t.us and verify ?report=<cid> opens Report Viewer automatically!
  const [jsonDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#feedback-download').click(),
  ]);
  const jsonText = await fs.readFile(await jsonDownload.path(), 'utf8');
  const cid = await page.evaluate(async ({ kitURL, text }) => {
    const kit = await import(kitURL);
    return kit.computeCID(text);
  }, { kitURL: adapter.kitURL, text: jsonText });

  await context.route(`https://256t.us/${cid}`, route => route.fulfill({ body: jsonText, contentType: 'application/json' }));
  const baseUrl = new URL(page.url());
  baseUrl.search = `?report=${cid}`;
  baseUrl.hash = '';
  await ready(page, baseUrl.href);
  await expect(page.locator('#feedback-viewer-dialog')).toBeVisible();
  await expect(page.locator('#feedback-viewer-output')).toContainText('ZIP and redaction test');
  await expect(page.locator('#feedback-viewer-output')).toContainText(cid);
});

test('createShell exposes feedback reporting by default (with paste AI fallback) and suppresses when feedback:false', async ({ page }) => {
  test.skip(Boolean(process.env.FRAGMENT_KIT_CONTRACT_CONFIG), 'Kit-level shell default test runs on reference demo.');
  await ready(page);
  const result = await page.evaluate(async kitURL => {
    const kit = await import(kitURL);
    const makeHost = () => {
      const iframe = document.createElement('iframe');
      iframe.style.display = 'none';
      document.body.append(iframe);
      return iframe;
    };
    // Test default-on vs feedback:false inside an isolated same-origin document so global state stays pristine.
    const cfgBase = {
      slug: 'bare-app', name: 'Bare App', storagePrefix: 'bare-app',
      canonicalOrigin: 'https://bare.hashbin.page/', recoveryOrigin: 'https://curtcox.github.io/bare/',
      repo: 'curtcox/bare', docs: 'docs/', gallery: 'gallery.html', documentType: 'bare',
    };
    const f1 = makeHost();
    const d1 = f1.contentDocument;
    const cfg1 = kit.createConfig(cfgBase, { document: d1 });
    // Mount compactShell directly against isolated document's header/more drawer.
    const header1 = kit.element('header', null, { className: 'fk-header' }, d1);
    const more1 = kit.element('button', 'More', { type: 'button', className: 'fk-more', 'aria-controls': 'fk-more-drawer' }, d1);
    const drawer1 = kit.createDialog('More', { id: 'fk-more-drawer', document: d1 });
    header1.append(more1);
    d1.body.append(header1);
    const shell1 = kit.compactShell({ header: header1, config: cfg1 });
    const hasDefaultBtn = Boolean(d1.getElementById('feedback-open'));
    shell1.feedback.open();
    await new Promise(r => setTimeout(r, 20));
    const pasteModel = d1.getElementById('feedback-ai-model')?.value ?? '';
    shell1.destroy();
    drawer1.destroy();
    f1.remove();

    const f2 = makeHost();
    const d2 = f2.contentDocument;
    const cfg2 = kit.createConfig({ ...cfgBase, feedback: false }, { document: d2 });
    const header2 = kit.element('header', null, { className: 'fk-header' }, d2);
    const more2 = kit.element('button', 'More', { type: 'button', className: 'fk-more', 'aria-controls': 'fk-more-drawer' }, d2);
    const drawer2 = kit.createDialog('More', { id: 'fk-more-drawer', document: d2 });
    header2.append(more2);
    d2.body.append(header2);
    const shell2 = kit.compactShell({ header: header2, config: cfg2 });
    const hasSuppressedBtn = Boolean(d2.getElementById('feedback-open'));
    shell2.destroy();
    drawer2.destroy();
    f2.remove();
    return { hasDefaultBtn, pasteModel, hasSuppressedBtn };
  }, adapter.kitURL);
  expect(result.hasDefaultBtn).toBe(true);
  expect(result.pasteModel).toBe('paste:chat');
  expect(result.hasSuppressedBtn).toBe(false);
});
