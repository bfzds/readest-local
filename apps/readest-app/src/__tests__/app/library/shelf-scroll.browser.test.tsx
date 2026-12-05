import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { forwardRef, useCallback, useRef } from 'react';
import {
  Virtuoso,
  VirtuosoGrid,
  type VirtuosoHandle,
  type VirtuosoGridHandle,
} from 'react-virtuoso';
import { restoreShelfScroll, saveShelfScroll } from '@/app/library/utils/shelfScroll';

const Grid = forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ style, ...props }, ref) => (
    <div
      {...props}
      ref={ref}
      className='bookshelf-items'
      style={{ ...style, display: 'grid', gridTemplateColumns: 'repeat(var(--columns, 4), 1fr)' }}
    />
  ),
);
const List = forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>((props, ref) => (
  <div {...props} ref={ref} className='bookshelf-items' />
));
const gridComponents = { List: Grid };
const listComponents = { List };
const row = (index: number) => (
  <div data-index={index} style={{ height: 96 }}>
    {index}
  </div>
);

function Shelf({
  group,
  grid,
  zoom,
  columns = 4,
}: {
  group: string;
  grid: boolean;
  zoom: number;
  columns?: number;
}) {
  const previous = useRef<(() => void) | undefined>(undefined);
  const gridHandle = useRef<VirtuosoGridHandle>(null);
  const listHandle = useRef<VirtuosoHandle>(null);
  const attach = useCallback(
    (el: HTMLElement | Window | null) => {
      previous.current?.();
      previous.current =
        el instanceof HTMLElement
          ? restoreShelfScroll(group, el, (index) =>
              (gridHandle.current ?? listHandle.current)?.scrollToIndex({ index, align: 'start' }),
            )
          : undefined;
    },
    [group],
  );
  const props = {
    totalCount: group === 'child' ? 1 : 160,
    style: { height: 260, width: 640 },
    scrollerRef: attach,
    itemContent: row,
  };
  return (
    <div style={{ zoom, '--columns': columns } as React.CSSProperties}>
      {grid ? (
        <VirtuosoGrid ref={gridHandle} key={group} {...props} components={gridComponents} />
      ) : (
        <Virtuoso ref={listHandle} key={group} {...props} components={listComponents} />
      )}
    </div>
  );
}

afterEach(() => {
  cleanup();
  for (const group of ['all', 'parent']) {
    sessionStorage.removeItem(`library-scroll-${group}`);
    sessionStorage.removeItem(`library-scroll-${group}-anchor`);
  }
});

it('restores the same visible book when zoom and grid column count change in a child group', async () => {
  const { container, rerender } = render(<Shelf group='' grid zoom={1.2} columns={4} />);
  const viewport = () => container.querySelector<HTMLElement>('[data-virtuoso-scroller]')!;
  let index = '';
  const bookOffset = () => {
    const book = container.querySelector(`[data-index="${index}"]`);
    return book
      ? book.getBoundingClientRect().top - viewport().getBoundingClientRect().top
      : Infinity;
  };
  await waitFor(() => expect(viewport().scrollHeight).toBeGreaterThan(2400));
  viewport().scrollTop = 970;
  await waitFor(() => {
    const top = viewport().getBoundingClientRect().top;
    const book = [
      ...container.querySelectorAll<HTMLElement>('.bookshelf-items > [data-index]'),
    ].find(
      (item) =>
        item.getBoundingClientRect().top <= top && item.getBoundingClientRect().bottom > top,
    );
    expect(Number(book?.dataset['index'])).toBeGreaterThan(15);
    index = book!.dataset['index']!;
  });
  const offset = bookOffset() / 1.2;
  saveShelfScroll('', viewport());
  rerender(<Shelf group='child' grid zoom={1} columns={2} />);
  await waitFor(() => expect(viewport().scrollHeight).toBe(viewport().clientHeight));
  rerender(<Shelf group='' grid zoom={1} columns={2} />);
  await waitFor(() => expect(Math.abs(bookOffset() - offset)).toBeLessThan(2));
});

it('stops restoring a legacy pixel position when the user starts scrolling', async () => {
  sessionStorage.setItem('library-scroll-all', '900');
  const viewport = document.createElement('div');
  viewport.style.cssText = 'height:100px;overflow:auto';
  const list = document.createElement('div');
  list.className = 'bookshelf-items';
  viewport.append(list);
  document.body.append(viewport);
  try {
    const stop = restoreShelfScroll('', viewport);
    viewport.dispatchEvent(new WheelEvent('wheel'));
    list.style.height = '2000px';
    viewport.scrollTop = 60;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    expect(viewport.scrollTop).toBe(60);
    stop?.();
    restoreShelfScroll('', viewport);
    expect(viewport.scrollTop).toBe(900);
  } finally {
    viewport.remove();
  }
});

it.each([
  [true, 1],
  [true, 1.2],
  [false, 1],
  [false, 1.2],
] as const)('restores each ancestor after leaving a one-row child (grid=%s, zoom=%s)', async (grid, zoom) => {
  const { container, rerender } = render(<Shelf group='' grid={grid} zoom={zoom} />);
  const viewport = () => container.querySelector<HTMLElement>('[data-virtuoso-scroller]')!;
  const frames = () =>
    new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  const rowOffset = (rowIndex: number) =>
    container
      .querySelector(`[data-index="${grid ? rowIndex * 4 : rowIndex}"]`)!
      .getBoundingClientRect().top - viewport().getBoundingClientRect().top;
  const go = (group: string) => rerender(<Shelf group={group} grid={grid} zoom={zoom} />);

  await waitFor(() => expect(viewport().scrollHeight).toBeGreaterThan(1200));
  viewport().scrollTop = 600;
  await frames();
  saveShelfScroll('', viewport());
  const rootOffset = rowOffset(7);
  go('parent');
  await waitFor(() => expect(viewport().scrollHeight).toBeGreaterThan(1200));
  expect(viewport().scrollTop).toBe(0);
  viewport().scrollTop = 240;
  await frames();
  const fourthRowOffset = rowOffset(3);
  saveShelfScroll('parent', viewport());
  go('child');
  await waitFor(() => expect(viewport().scrollHeight).toBe(viewport().clientHeight));
  go('parent');
  await waitFor(() => expect(Math.abs(rowOffset(3) - fourthRowOffset)).toBeLessThan(2));
  await frames();
  expect(Math.abs(viewport().scrollTop - 240)).toBeLessThan(1);
  go('');
  await waitFor(() => expect(Math.abs(rowOffset(7) - rootOffset)).toBeLessThan(2));
  await frames();
  expect(Math.abs(viewport().scrollTop - 600)).toBeLessThan(1);
});
