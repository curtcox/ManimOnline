import { test, expect } from '@playwright/test';
import { ready } from './adapter.js';
// Under reduced motion, a style change on an element that declares no transition starts none.
// Shortening every transition instead (transition-duration on *) starts one for every property,
// visibility included, and Linux WebKit can leave those running for seconds, hiding content.
test('reduced motion starts no transitions on elements that declare none', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }); await ready(page);
  const result = await page.evaluate(() => {
    const box = document.createElement('div');
    box.textContent = 'Reduced motion probe';
    box.style.visibility = 'hidden';
    document.body.append(box);
    getComputedStyle(box).visibility;
    box.style.visibility = 'visible'; box.style.opacity = '0.5'; box.style.marginLeft = '10px';
    getComputedStyle(box).visibility;
    const started = box.getAnimations().map(animation => animation.transitionProperty ?? animation.constructor.name);
    const visibility = getComputedStyle(box).visibility;
    box.remove();
    return { started, visibility };
  });
  expect(result).toEqual({ started: [], visibility: 'visible' });
});
