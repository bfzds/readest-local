import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useAndroidBack } from '@/hooks/useAndroidBack';
import { useKeyDownActions } from '@/hooks/useKeyDownActions';
import { interceptKeys } from '@/utils/bridge';

vi.mock('@/services/environment', () => ({ isTauriAppPlatform: () => true }));
vi.mock('@/utils/bridge', () => ({ interceptKeys: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('a native swipe closes only the active overlay, then handles the page, then releases Back', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android');
  const cancel = vi.fn();
  const goUp = vi.fn();
  const Overlay = () => {
    useKeyDownActions({ onCancel: cancel });
    return null;
  };
  const Page = ({ nested, overlay }: { nested: boolean; overlay: boolean }) => {
    useAndroidBack(goUp, nested, true);
    return overlay ? <Overlay /> : null;
  };

  // React installs child effects before page effects on a shared mount.
  const { rerender } = render(<Page nested overlay />);
  expect(window.onNativeKeyDown?.('Back', 4)).toBe(true);
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(goUp).not.toHaveBeenCalled();
  rerender(<Page nested overlay={false} />);
  expect(window.onNativeKeyDown?.('Back', 4)).toBe(true);
  expect(goUp).toHaveBeenCalledTimes(1);
  rerender(<Page nested={false} overlay={false} />);
  expect(window.onNativeKeyDown?.('Back', 4)).toBe(false);
  expect(vi.mocked(interceptKeys).mock.calls).toEqual([[{ backKey: true }], [{ backKey: false }]]);
});
