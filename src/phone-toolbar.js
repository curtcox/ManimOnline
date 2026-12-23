// The kit's header is one slim row at every phone width. There the tabs and the main action sit in a
// row under it and the other controls move to More; on a wider screen they share the header again.
export function mountPhoneToolbar({ header, toolbar, menu, keep, window = globalThis.window }) {
  const media = window.matchMedia('(max-width: 767px)');
  let order = null;
  function place() {
    if (media.matches === Boolean(order)) return;
    if (media.matches) {
      order = [...toolbar.children];
      header.after(toolbar);
      const moved = order.filter(node => !node.matches(keep));
      menu.querySelector('#fk-chrome-toggle').after(...moved);
    } else {
      toolbar.append(...order);
      header.insertBefore(toolbar, header.querySelector('.fk-status-summary'));
      order = null;
    }
  }
  media.addEventListener('change', place);
  place();
}
