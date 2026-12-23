// Test fixture only: parse the link, show the document as text, and the P2PMFA notice. Never deploy.
import { createConfig, createUrlState } from '../../../src/index.js';
import { createP2pmfaHandoffs, createP2pmfaNotice } from '../../../src/connect/index.js';

const here = new URL('./', location.href).href;
const config = createConfig({ slug: 'p2pmfa-fixture', name: 'P2PMFA fixture', storagePrefix: 'p2pmfa-fixture', canonicalOrigin: here, recoveryOrigin: here,
  repo: 'curtcox/fixture', docs: 'docs/', gallery: 'gallery.html', documentType: 'notes', p2pmfa: { check: true, signedLinks: true } });
const urlState = createUrlState({ config, type: { type: 'notes', normalize: doc => ({ src: String(doc.src) }), isDefault: () => true } });
let intent;
try { intent = urlState.parse(location.href); }
catch (error) { document.getElementById('error').textContent = error.message; }
if (intent) {
  // A CID link would load from HashBin here; the fixture shows only the CID.
  document.getElementById('doc').textContent = intent.kind === 'cid' ? `CID ${intent.cid}` : intent.doc?.src ?? '';
  createP2pmfaNotice({ handoffs: createP2pmfaHandoffs({ config }), intent, container: document.getElementById('app') });
}
