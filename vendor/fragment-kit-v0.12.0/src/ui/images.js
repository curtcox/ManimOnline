/** Calls `onImages(files)` for images pasted into or dropped on `dialog`; `onOther(file)` gets another dropped file. */
export function acceptImages(dialog, onImages, onOther = () => {}) {
  const isImage = item => item.type.startsWith('image/');
  dialog.addEventListener('paste', event => {
    const image = [...(event.clipboardData?.items ?? [])].find(isImage)?.getAsFile();
    if (!image) return;
    event.preventDefault();
    onImages([image]);
  });
  dialog.addEventListener('dragover', event => event.preventDefault());
  dialog.addEventListener('drop', event => {
    event.preventDefault();
    const files = [...(event.dataTransfer?.files ?? [])], images = files.filter(isImage);
    if (images.length) onImages(images);
    else if (files[0]) onOther(files[0]);
  });
}
