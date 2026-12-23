/* "Report a problem" as this app sets it up: what a report holds after real use, opened as its owner would. */
const { chromium, firefox, webkit } = require('playwright');
const assert = require('node:assert/strict');
const KIT = '../../vendor/fragment-kit-v0.12.1';
const base = process.env.FRAGMENT_KIT_BASE_URL || process.argv[2] || 'http://127.0.0.1:8000/', engine = process.env.BROWSER || 'chromium';
const PLANTED = ['plantedname', 'planted words typed in', 'sk-planted1234567890abcdef', 'someone@planted.example', 'compressed=', 'doc='];
const [NAME, TYPED, KEY, EMAIL] = PLANTED;

(async () => {
  const { fakeReportsRelay } = await import(KIT + '/testing/fixtures/fake-reports-relay.mjs');
  const browser = await { chromium, firefox, webkit }[engine].launch();
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' }), relay = await fakeReportsRelay(context);
    await context.route(/\/src\/core\/config\.js$/, async route => {
      const response = await route.fetch(), body = await response.text(), call = 'validateFeedbackConfig(input.feedback)';
      const problemReports = { ...relay.settings, deployments: [base] };
      await route.fulfill({ response, body: body.replace(call, `validateFeedbackConfig({ ...input.feedback, problemReports: ${JSON.stringify(problemReports)} })`) });
    });
    const page = await context.newPage();
    const show = (src, error) => page.evaluate(src => { document.getElementById('error').textContent = ''; ManimOnline.editor.setValue(src, -1); document.getElementById('render-animation').click(); }, src)
      .then(() => page.waitForFunction(error => error ? document.getElementById('error').textContent.includes(error) : document.querySelector('.manim-stage svg'), error, { timeout: 180000 }));
    await page.goto(base + '?run=0#' + encodeURIComponent(`digraph { ${NAME} -> "${TYPED}" }`)); await page.waitForSelector('body[data-ready="true"]');
    // Mistakes in a diagram and in a scene are the person's own: shown, and not offered as defects.
    await show(`digraph { ${NAME} -> `, 'syntax error');
    const scene = `# ${EMAIL} ${KEY}\nfrom manim import *\nclass ${NAME}(Scene):\n def construct(self):\n  self.add(Text("${TYPED}"))\n`;
    await show(scene + `  raise ValueError("${TYPED}")\n`, TYPED);
    assert.equal(await page.locator('.fk-report-error').count(), 0, "the source's own errors are not offered as defects");
    await show(scene, '');
    // A defect in the app, whose message repeats the source and a key.
    await page.evaluate(([name, typed, key]) => {
      document.getElementById('manim-export-format').value = 'png';
      ManimExport.png = async () => new Blob(['x']); document.getElementById('download').click();
      return new Promise(resolve => setTimeout(resolve, 200)).then(() => {
        ManimExport.png = async () => { throw new Error(`Lost "${name}" and ${typed} with api_key=${key}`); }; document.getElementById('download').click();
      });
    }, [NAME, TYPED, KEY]);
    await page.waitForFunction(() => document.querySelector('#export-status .fk-report-error'));
    await page.evaluate(() => document.querySelector('#export-status .fk-report-error').click());
    const dialog = page.getByRole('dialog', { name: 'Report a problem' }), shown = await dialog.locator('pre').textContent();
    assert.deepEqual(relay.requests, [], 'nothing is sent before Send');
    await dialog.getByRole('button', { name: 'Send report' }).click();
    await page.getByRole('dialog', { name: 'Report sent' }).waitFor();
    assert.equal(relay.reports.length, 1); const [{ text, headers }] = relay.reports, report = JSON.parse(text);
    assert.equal(text, shown); assert.equal(headers.authorization, undefined);
    for (const planted of PLANTED) assert.ok(!text.includes(planted), `${planted} is in the report`);
    const steps = report.steps.map(step => step.what);
    for (const step of ['opened a scene or diagram', 'ran the scene', 'drew the diagram', 'downloaded']) assert.ok(steps.includes(step), step);
    assert.equal(report.errors.length, 1);
    console.log(`Problem reports passed in ${engine}.`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
