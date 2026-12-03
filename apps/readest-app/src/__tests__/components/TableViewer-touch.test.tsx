import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import TableViewer from '@/app/reader/components/TableViewer';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/store/themeStore', () => ({ useThemeStore: () => ({}) }));
afterEach(cleanup);

it('keeps native scrolling at original size and releases a cancelled zoom drag', () => {
  const onClose = vi.fn();
  const { container } = render(
    <TableViewer
      html='<table><tr><td>Cell</td></tr></table>'
      gridInsets={{ top: 0, left: 0, right: 0, bottom: 0 }}
      onClose={onClose}
    />,
  );
  const content = container.querySelector<HTMLElement>('.table-viewer-content')!;
  let captured: number | null = null;
  content.setPointerCapture = vi.fn((id) => {
    captured = id;
  });
  content.hasPointerCapture = (id) => id === captured;
  content.releasePointerCapture = vi.fn(() => {
    captured = null;
  });
  const touch = (type: string, x = 10, id = 1) => {
    const event = new MouseEvent(type, { clientX: x, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'pointerId', { value: id });
    Object.defineProperty(event, 'pointerType', { value: 'touch' });
    fireEvent(content, event);
  };
  touch('pointerdown');
  expect(captured).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Zoom In' }));
  touch('pointerdown');
  expect(captured).toBe(1);
  const start = content.style.transform;
  touch('pointermove', 20, 2);
  expect(content.style.transform).toBe(start);
  touch('pointermove', 40);
  expect(content.style.transform).not.toBe(start);
  touch('pointercancel');
  expect(captured).toBeNull();
  const end = content.style.transform;
  touch('pointermove', 120);
  expect(content.style.transform).toBe(end);
  expect(onClose).not.toHaveBeenCalled();
});
