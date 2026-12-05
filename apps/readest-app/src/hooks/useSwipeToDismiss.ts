import { useRef } from 'react';

import { useDrag } from '@/hooks/useDrag';

const VELOCITY_THRESHOLD = 0.5;

export const useSwipeToDismiss = (
  onDismiss: () => void,
  onDragMove?: (data: { clientY: number }) => void,
) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const panelHeight = useRef(1.0);
  const restoreDrag = useRef<(() => void) | null>(null);

  const handleVerticalDragMove = (data: { clientY: number }) => {
    const heightFraction = data.clientY / window.innerHeight;
    const newTop = Math.max(0.0, Math.min(1, heightFraction));
    const panel = panelRef.current;
    const overlay = overlayRef.current;

    if (panel && overlay) {
      if (!restoreDrag.current) {
        const { transition, transform } = panel.style;
        const opacity = overlay.style.opacity;
        const height = panelHeight.current;
        restoreDrag.current = () => {
          Object.assign(panel.style, { transition, transform });
          overlay.style.opacity = opacity;
          panelHeight.current = height;
          onDragMove?.({ clientY: 0 });
        };
      }
      panelHeight.current = newTop;
      panel.style.transition = 'none';
      panel.style.transform = `translateY(${newTop * 100}%)`;
      overlay.style.opacity = `${1 - heightFraction}`;
    }

    onDragMove?.(data);
  };

  const handleVerticalDragEnd = (data: { velocity: number; clientY: number }) => {
    restoreDrag.current = null;
    const panel = panelRef.current;
    const overlay = overlayRef.current;

    if (!panel || !overlay) return;

    if (
      data.velocity > VELOCITY_THRESHOLD ||
      (data.velocity >= 0 && data.clientY >= window.innerHeight * 0.5)
    ) {
      const transitionDuration = 0.15 / Math.max(data.velocity, 0.5);
      panel.style.transition = `transform ${transitionDuration}s ease-out`;
      panel.style.transform = 'translateY(100%)';
      overlay.style.transition = `opacity ${transitionDuration}s ease-out`;
      overlay.style.opacity = '0';
      setTimeout(() => onDismiss(), 300);
    } else {
      panel.style.transition = 'transform 0.3s ease-out';
      panel.style.transform = 'translateY(0%)';
      overlay.style.transition = 'opacity 0.3s ease-out';
      overlay.style.opacity = '0.8';
      onDragMove?.({ clientY: 0 });
    }
  };

  const handleVerticalDragKeyDown = () => {};

  const { handleDragStart: handleVerticalDragStart } = useDrag(
    handleVerticalDragMove,
    handleVerticalDragKeyDown,
    handleVerticalDragEnd,
    'row-resize',
    () => {
      restoreDrag.current?.();
      restoreDrag.current = null;
    },
  );

  return { panelRef, overlayRef, panelHeight, handleVerticalDragStart };
};
