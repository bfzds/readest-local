const scrollKey = (group: string) => `library-scroll-${group || 'all'}`;

export const saveShelfScroll = (group: string, viewport: HTMLElement | null) => {
  if (viewport) sessionStorage.setItem(scrollKey(group), String(viewport.scrollTop));
};

/** Called on the new group's own Virtuoso viewport, which initially renders only its probe row. */
export const restoreShelfScroll = (group: string, viewport: HTMLElement) => {
  const target = Number(sessionStorage.getItem(scrollKey(group)));
  if (!Number.isFinite(target) || target <= 0) return;

  const apply = () => {
    viewport.scrollTop = target;
    return Math.abs(viewport.scrollTop - target) < 1;
  };
  if (apply()) return;

  const stop = () => {
    observer.disconnect();
    viewport.removeEventListener('pointerdown', stop);
    viewport.removeEventListener('wheel', stop);
    viewport.removeEventListener('keydown', stop);
  };
  const observer = new ResizeObserver(() => {
    if (apply()) stop();
  });
  observer.observe(viewport);
  const list = viewport.querySelector('.bookshelf-items');
  if (list) observer.observe(list, { box: 'border-box' });
  // The reader may start scrolling before a large library finishes measuring.
  viewport.addEventListener('pointerdown', stop, { passive: true });
  viewport.addEventListener('wheel', stop, { passive: true });
  viewport.addEventListener('keydown', stop);
  return stop;
};
