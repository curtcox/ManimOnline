import { createElements } from '../../ui/dialog.js';

/** Inspects, downloads and deletes a model that runs in this browser. Weights are fetched only after approval. */
export function createBrowserModelSettings({ ai, attempt, say, onChange, document }) {
  const { element, button, labelled } = createElements(document);
  const cid = element('input', null, { 'aria-label': 'Browser model manifest CID', placeholder: '256t manifest CID or saved link' });
  const inspect = button('Inspect model manifest'), info = element('p', '');
  const approve = element('input', null, { type: 'checkbox', 'aria-label': 'Approve model download' });
  const download = button('Download verified model'), remove = button('Delete model data');
  let loaded = null;
  const inspected = () => {
    if (!loaded) throw new Error('Inspect a model manifest first.');
    return loaded;
  };
  inspect.onclick = () => attempt(async () => {
    loaded = null;
    const next = await ai.loadModel(cid.value), { name, license, source, requires, mirrors } = next.manifest;
    approve.checked = false;
    const storage = await globalThis.navigator?.storage?.estimate?.();
    const free = storage?.quota ? storage.quota - (storage.usage ?? 0) : 'unknown';
    loaded = next;
    info.textContent = `${name}: ${next.bytes} bytes. Licence ${license.id} (${license.url}). Source ${source}. `
      + `Memory needed ${requires.memoryBytes} bytes. Free storage ${free}. Mirrors ${JSON.stringify(mirrors)}. `
      + 'A CID proves unchanged bytes; it does not prove model quality or safety.';
    onChange();
  });
  download.onclick = () => attempt(async () => {
    const onProgress = ({ completed, total }) => say(`${completed}/${total} verified bytes.`);
    const { bytes } = await ai.downloadModel(inspected().cid, { consent: approve.checked, onProgress });
    say(`Model ready: ${bytes} bytes.`);
  });
  remove.onclick = () => attempt(async () => {
    await ai.removeModel(inspected().cid);
    loaded = null;
    say('Model data deleted.');
    onChange();
  });
  return [
    element('h3', 'Browser model storage'), cid, inspect, info,
    labelled(approve, ' I approve the size, licence, source, memory and mirrors shown above.'), download, remove,
  ];
}
