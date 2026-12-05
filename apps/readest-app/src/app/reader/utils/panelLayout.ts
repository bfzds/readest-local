// The panels share the reader's full-width flex row. Budget their requested
// widths before docking either one, so an overlay cannot cause a resize loop.
export function getDockedPanels(
  width: number,
  sidebarWidth: string | null,
  notebookWidth: string | null,
) {
  let remaining = width;
  const dock = (size: string | null) => {
    if (!size || width < 640) return false;
    const pixels = size.endsWith('%') ? (parseFloat(size) * width) / 100 : parseFloat(size);
    const panel = Math.max(240, Math.min(pixels, width * 0.45));
    if (remaining - panel < 480) return false;
    remaining -= panel;
    return true;
  };
  return { sidebar: dock(sidebarWidth), notebook: dock(notebookWidth) };
}
