const scrollKey = (group: string) => `library-scroll-${group || 'all'}`;
const cells = '.bookshelf-items > [data-index]';
type ShelfAnchor = {
  index: number;
  id?: string;
  offset: number;
  zoom: number;
  columns: string;
  width: number;
};
const layout = (viewport: HTMLElement) => {
  const list = viewport.querySelector('.bookshelf-items');
  return {
    zoom: viewport.offsetWidth ? viewport.getBoundingClientRect().width / viewport.offsetWidth : 1,
    columns: list ? getComputedStyle(list).gridTemplateColumns : '',
    width: viewport.clientWidth,
  };
};

export const saveShelfScroll = (group: string, viewport: HTMLElement | null) => {
  if (!viewport) return;
  const key = scrollKey(group);
  sessionStorage.setItem(key, String(viewport.scrollTop));
  const top = viewport.getBoundingClientRect().top;
  const first = Array.from(viewport.querySelectorAll<HTMLElement>(cells)).find((item) => {
    const rect = item.getBoundingClientRect();
    return rect.bottom > top && rect.top < top + viewport.getBoundingClientRect().height;
  });
  if (!first || viewport.scrollTop <= 0) {
    sessionStorage.removeItem(`${key}-anchor`);
    return;
  }
  const geometry = layout(viewport);
  const anchor: ShelfAnchor = {
    ...geometry,
    index: Number(first.dataset['index']),
    id: first.querySelector<HTMLElement>('[data-selection-id]')?.dataset['selectionId'],
    offset: (first.getBoundingClientRect().top - top) / geometry.zoom,
  };
  sessionStorage.setItem(`${key}-anchor`, JSON.stringify(anchor));
};

/** Called on the new group's own Virtuoso viewport, which initially renders only its probe row. */
export const restoreShelfScroll = (
  group: string,
  viewport: HTMLElement,
  seek?: (index: number) => void,
  indexOf?: (id: string) => number,
) => {
  const key = scrollKey(group);
  const target = Number(sessionStorage.getItem(key));
  if (!Number.isFinite(target) || target <= 0) return;
  let anchor: ShelfAnchor | null = null;
  try {
    anchor = JSON.parse(sessionStorage.getItem(`${key}-anchor`) ?? 'null');
  } catch {
    /* A legacy pixel position can still be restored. */
  }
  let frame = 0;
  let seeking = false;
  let stopped = false;

  const restoreAnchor = () => {
    if (!anchor || !seek) return false;
    const geometry = layout(viewport);
    if (
      !geometry.columns ||
      (geometry.width === anchor.width &&
        geometry.columns === anchor.columns &&
        Math.abs(geometry.zoom - anchor.zoom) < 0.001)
    )
      return false;
    const index = anchor.id && indexOf ? indexOf(anchor.id) : anchor.index;
    if (!Number.isInteger(index) || index < 0 || !Number.isFinite(anchor.offset)) return false;
    if (!seeking) {
      seeking = true;
      let attempts = 0;
      const locate = () => {
        if (stopped) return;
        const item = viewport.querySelector<HTMLElement>(
          `.bookshelf-items > [data-index="${index}"]`,
        );
        if (item) {
          const distance =
            (item.getBoundingClientRect().top - viewport.getBoundingClientRect().top) /
              geometry.zoom -
            anchor!.offset;
          viewport.scrollTop += distance;
          stop();
        } else if (++attempts < 90) {
          if (attempts % 6 === 1) seek(index);
          frame = requestAnimationFrame(locate);
        } else stop();
      };
      frame = requestAnimationFrame(locate);
    }
    return true;
  };

  const apply = () => {
    if (restoreAnchor()) return false;
    viewport.scrollTop = target;
    return Math.abs(viewport.scrollTop - target) < 1;
  };

  const stop = () => {
    stopped = true;
    cancelAnimationFrame(frame);
    observer.disconnect();
    viewport.removeEventListener('pointerdown', stop);
    viewport.removeEventListener('wheel', stop);
    viewport.removeEventListener('keydown', stop);
  };
  const observer = new ResizeObserver(() => {
    if (apply()) stop();
  });
  if (apply()) return;
  observer.observe(viewport);
  const list = viewport.querySelector('.bookshelf-items');
  if (list) observer.observe(list, { box: 'border-box' });
  // The reader may start scrolling before a large library finishes measuring.
  viewport.addEventListener('pointerdown', stop, { passive: true });
  viewport.addEventListener('wheel', stop, { passive: true });
  viewport.addEventListener('keydown', stop);
  return stop;
};
