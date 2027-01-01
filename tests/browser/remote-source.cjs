/* A ?url= link to another site fetches nothing until the reader agrees. */
const assert=require('node:assert/strict'),{chromium,firefox,webkit}=require('playwright'),base=process.argv[2]||'http://127.0.0.1:8000/',engine=process.argv[3]||'chromium';
(async()=>{
 const browser=await({chromium,firefox,webkit}[engine]).launch();
 try{
  const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();page.setDefaultTimeout(30000);let asked=0;
  await context.route('https://elsewhere.example/**',route=>{asked++;return route.fulfill({body:'digraph { remote_node }',headers:{'Access-Control-Allow-Origin':'*'}});});
  const source=()=>page.evaluate(()=>ManimOnline.editor.getValue()),link=base+'?run=0&type=dot&url='+encodeURIComponent('https://elsewhere.example/a.dot');
  await page.goto(link);const dialog=page.locator('#remote-source');await dialog.waitFor();
  assert.match(await dialog.textContent(),/https:\/\/elsewhere\.example\/a\.dot/);assert.equal(asked,0,'nothing is fetched before the answer');
  await dialog.getByRole('button',{name:'Cancel'}).click();await dialog.waitFor({state:'detached'});
  assert.equal(asked,0);assert.ok(!(await source()).includes('remote_node'));assert.match(await page.locator('#hashbin-status').textContent(),/Nothing was loaded/);
  await page.goto('about:blank');await page.goto(link);await page.locator('#remote-source-load').click();
  await page.waitForFunction(()=>ManimOnline.editor.getValue().includes('remote_node'));assert.equal(asked,1);
  await page.goto('about:blank');await page.goto(base+'?run=0&url=viz-sample.dot');await page.waitForFunction(()=>globalThis.ManimOnline);await page.waitForFunction(()=>/Source load failed|HTTP 404/.test(document.getElementById('hashbin-status').textContent));
  assert.equal(await page.locator('#remote-source').count(),0,'this site\'s own files need no question');
  await page.goto('about:blank');await page.goto(base+'?run=0&url='+encodeURIComponent('data:text/plain,x'));await page.waitForFunction(()=>/cannot be loaded/.test(document.getElementById('hashbin-status')?.textContent));
  console.log(engine+': a link to another site asks before loading');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
