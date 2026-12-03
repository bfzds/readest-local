import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { forwardRef, useCallback, useRef } from 'react';
import { Virtuoso, VirtuosoGrid } from 'react-virtuoso';
import { restoreShelfScroll, saveShelfScroll } from '@/app/library/utils/shelfScroll';

const Grid = forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ style, ...props }, ref) => (
    <div
      {...props}
      ref={ref}
      className='bookshelf-items'
      style={{ ...style, display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)' }}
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

function Shelf({ group, grid, zoom }: { group: string; grid: boolean; zoom: number }) {
  const previous = useRef<(() => void) | undefined>(undefined);
  const attach = useCallback(
    (el: HTMLElement | Window | null) => {
      previous.current?.();
      previous.current = el instanceof HTMLElement ? restoreShelfScroll(group, el) : undefined;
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
    <div style={{ zoom }}>
      {grid ? (
        <VirtuosoGrid key={group} {...props} components={gridComponents} />
      ) : (
        <Virtuoso key={group} {...props} components={listComponents} />
      )}
    </div>
  );
}

afterEach(() => {
  cleanup();
  for (const group of ['all', 'parent']) sessionStorage.removeItem(`library-scroll-${group}`);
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
