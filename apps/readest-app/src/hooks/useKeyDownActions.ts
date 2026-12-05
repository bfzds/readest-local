import { RefObject, useEffect, useRef } from 'react';
import { useAndroidBack } from './useAndroidBack';

interface UseKeyDownOptions {
  onCancel?: () => void;
  onConfirm?: () => void;
  enabled?: boolean;
  elementRef?: RefObject<HTMLElement | null>;
}

const cancelLayers: (() => void)[] = [];
const cancelTopLayer = (event: KeyboardEvent) => {
  if (event.key !== 'Escape' || event.isComposing) return;
  const cancel = cancelLayers.at(-1);
  if (!cancel) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  cancel();
};

export const useKeyDownActions = ({
  onCancel,
  onConfirm,
  enabled = true,
  elementRef: providedRef,
}: UseKeyDownOptions) => {
  const internalRef = useRef<HTMLDivElement | null>(null);
  const elementRef = providedRef || internalRef;
  // Keep the latest callbacks reachable from the (once-registered) listener so
  // rerenders don't leave a stale closure behind.
  const onCancelRef = useRef(onCancel);
  const onConfirmRef = useRef(onConfirm);
  onCancelRef.current = onCancel;
  onConfirmRef.current = onConfirm;
  useAndroidBack(onCancel, enabled);

  useEffect(() => {
    if (!enabled) return;

    const cancel = () => onCancelRef.current?.();
    if (onCancelRef.current) {
      cancelLayers.push(cancel);
      window.addEventListener('keydown', cancelTopLayer, true);
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Enter' && onConfirmRef.current) {
        // When a button has focus the browser turns Enter into a click on
        // that button; calling onConfirm here as well would run it twice.
        if ((event.target as HTMLElement | null)?.tagName !== 'BUTTON') {
          onConfirmRef.current?.();
        }
        event.stopPropagation();
      }
    };

    // Capture the element so cleanup can detach from it even after the ref
    // has moved on; the previous code never removed this listener at all.
    const element = elementRef.current;
    window.addEventListener('keydown', handleKeyDown);
    element?.addEventListener('keydown', handleKeyDown);

    return () => {
      const index = cancelLayers.indexOf(cancel);
      if (index !== -1) cancelLayers.splice(index, 1);
      if (cancelLayers.length === 0) window.removeEventListener('keydown', cancelTopLayer, true);
      window.removeEventListener('keydown', handleKeyDown);
      element?.removeEventListener('keydown', handleKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  return internalRef;
};
