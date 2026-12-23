import { ServiceError } from './errors.js';
import { createDialog, element } from '../ui/dialog.js';
import { FRAME_VERSION } from './dba-protocol.js';

/** Browser attachment: a lazily created iframe inside the kit dialog, shown only when the frame asks. */
export function iframeAttachment({ frameUrl, document, timeout }) {
  const origin = new URL(frameUrl).origin, host = new URL(frameUrl).host;
  return () => new Promise((resolve, reject) => {
    // A `close` the frame asked for (hide) is not the person cancelling. The event is queued, so the
    // mark lasts until it arrives: Firefox runs it before the frame's next message (`connected`).
    let dialog = createDialog(host, { document, id: 'fk-dba-frame', onClose: () => {
      if (!handlers.hiding) handlers.onClose?.();
      handlers.hiding = false;
    } });
    const note = element('p', `Approvals, keys and credentials stay on ${host}. This app only receives service responses.`,
      { className: 'fk-connect-note' }, document);
    // `origin`, not `no-referrer`: the frame learns only the origin it already gets from the
    // handshake, and browsers that honour no-referrer here (Firefox 157+) mask
    // location.ancestorOrigins to "null", which the frame must refuse (DBA spec/frame.md §2).
    const iframe = element('iframe', null, { title: host, src: frameUrl, referrerpolicy: 'origin', className: 'fk-dba-frame' }, document);
    iframe.style.height = '0px';
    const handlers = {};
    dialog.body.append(note, iframe);
    const timer = setTimeout(() => {
      remove();
      reject(new ServiceError('unavailable', `${host} did not load. Check your connection and try again.`, { service: 'dba' }));
    }, timeout);
    function remove() {
      clearTimeout(timer);
      dialog?.destroy();
      dialog = null;
    }
    iframe.addEventListener('load', () => {
      clearTimeout(timer);
      const channel = new MessageChannel();
      // An exact target origin: the port reaches only devicebasedauth.org (or the configured loopback frame).
      iframe.contentWindow.postMessage({ dba: 'frame', v: FRAME_VERSION }, origin, [channel.port2]);
      resolve({ port: channel.port1, handlers,
        // Inline display keeps the frame visible under the kit's empty-element rule.
        show(height) {
          iframe.style.display = 'block';
          iframe.style.width = '100%';
          iframe.style.height = `${Math.max(160, Math.min(900, Number(height) || 0))}px`;
          dialog?.open();
        },
        hide() {
          if (dialog?.dialog.open) {
            handlers.hiding = true;
            dialog.dialog.close();
          }
        },
        remove });
    }, { once: true });
  });
}
