import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Dialog from '@/components/Dialog';
import { useSwipeToDismiss } from '@/hooks/useSwipeToDismiss';

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({}) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/hooks/useViewportWidth', () => ({ useNarrowViewport: () => true }));
afterEach(cleanup);

const swipe = (handle: Element) => {
  fireEvent.touchStart(handle, { touches: [{ clientX: 5, clientY: 10 }] });
  fireEvent.touchMove(window, { touches: [{ clientX: 5, clientY: 110 }] });
};

it('returns a partially opened dialog to its snap height on touchcancel', () => {
  const close = vi.fn();
  const { container } = render(
    <Dialog isOpen snapHeight={0.6} onClose={close}>
      content
    </Dialog>,
  );
  const modal = container.querySelector<HTMLElement>('.modal-box')!;
  const overlay = container.querySelector<HTMLElement>('.overlay')!;
  const initialOpacity = overlay.style.opacity;
  const initialTransform = modal.style.transform;
  swipe(container.querySelector('.drag-handle')!);
  expect(modal.style.height).toBe('100%');
  expect(modal.style.transform).not.toBe(initialTransform);
  fireEvent.touchCancel(window);
  expect(modal.style.height).toBe('60%');
  expect(modal.style.transform).toBe(initialTransform);
  expect(overlay.style.opacity).toBe(initialOpacity);
  expect(document.querySelector('.drag-shield')).toBeNull();
  expect(close).not.toHaveBeenCalled();
});

it('restores the reader panel and its backdrop after a cancelled swipe', () => {
  const dismiss = vi.fn();
  const track = vi.fn();
  function Panel() {
    const { panelRef, overlayRef, handleVerticalDragStart } = useSwipeToDismiss(dismiss, track);
    return (
      <>
        <div ref={overlayRef} style={{ opacity: 0.8 }} />
        <div ref={panelRef} onTouchStart={handleVerticalDragStart} />
      </>
    );
  }
  const { container } = render(<Panel />);
  const [overlay, panel] = Array.from(container.children) as HTMLElement[];
  swipe(panel!);
  expect(panel!.style.transform).toContain('translateY');
  fireEvent.touchCancel(window);
  expect(panel!.style.transform).toBe('');
  expect(overlay!.style.opacity).toBe('0.8');
  expect(track).toHaveBeenLastCalledWith({ clientY: 0 });
  expect(dismiss).not.toHaveBeenCalled();
});
