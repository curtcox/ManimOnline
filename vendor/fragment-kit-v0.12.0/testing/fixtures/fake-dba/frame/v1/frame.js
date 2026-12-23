// Fake devicebasedauth.org frame for tests and the loopback demo. Never deploy.
import { createFakeFrameCore, validEmbedder } from '../../frame-core.js';
import { createFakeCronly } from '../../../services/fake-cronly.js';
import { createFakeSubetha } from '../../../services/fake-subetha.js';
import { createFakeHashbin } from '../../../services/fake-hashbin.js';
import { createFakeNotjustme } from '../../../services/fake-notjustme.js';

const panel = document.getElementById('panel'), text = document.getElementById('panel-text');
const reasons = { consent: 'asks to use cronly and subetha through this fake devicebasedauth.org.', confirm_forget: 'asks to forget this device. Its fake credential will be deleted.' };
let decide = null;
document.getElementById('approve').onclick = () => decide?.(true);
document.getElementById('decline').onclick = () => decide?.(false);
const vault = createFakeNotjustme();
// One fake secret, so the notjustme.us fixture app has something to drill.
vault.addSecret('sec_00000000000000000001');
const services = { 'cronly.org': createFakeCronly(), 'subetha.us': createFakeSubetha(), 'hashbin.org': createFakeHashbin(), 'notjustme.us': vault };
let bound = false;
// First message only, from the parent window only (spec §3).
window.addEventListener('message', event => {
  if (bound || event.source !== window.parent || event.source === window) return;
  if (event.data?.dba !== 'frame' || event.data.v !== 1 || event.ports.length !== 1 || !validEmbedder(event.origin)) return;
  // As the real frame (spec §2 step 3): a masked "null" is refused too, so an embedding that hides it fails here.
  if (location.ancestorOrigins && location.ancestorOrigins[0] !== event.origin) return;
  bound = true;
  // Durable gates (release 1.4 draft) are on; nothing is held unless a test calls fakeCore.holdNext().
  const core = createFakeFrameCore({ embedder: event.origin, services, durableGates: true, panel: {
    show(reason, embedder, done) { text.textContent = `${embedder} ${reasons[reason] ?? 'needs your attention.'}`; panel.hidden = false; decide = value => { decide = null; done(value); }; },
    hide() { panel.hidden = true; },
  } });
  core.attach(event.ports[0]);
  // Tests on this frame's own origin may simulate another sender or an unlinked account.
  window.fakeServices = services; window.fakeCore = core;
});
