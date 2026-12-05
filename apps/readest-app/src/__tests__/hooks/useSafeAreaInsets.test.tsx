import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useSafeAreaInsets } from '@/hooks/useSafeAreaInsets';
import { useThemeStore } from '@/store/themeStore';
import { getSafeAreaInsets, getStatusBarHeight } from '@/utils/bridge';

vi.mock('@/context/EnvContext', () => {
  const appService = { hasSafeAreaInset: true };
  return { useEnv: () => ({ appService }) };
});
vi.mock('@/utils/bridge', () => ({
  getSafeAreaInsets: vi.fn(),
  getStatusBarHeight: vi.fn(),
}));
afterEach(cleanup);

it('applies the newly hidden bars and ignores a late measurement from before the change', async () => {
  let finishOld!: (insets: { top: number; right: number; bottom: number; left: number }) => void;
  vi.mocked(getSafeAreaInsets)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOld = resolve;
        }),
    )
    .mockResolvedValueOnce({ top: 0, right: 4, bottom: 0, left: 0 });
  vi.mocked(getStatusBarHeight)
    .mockResolvedValueOnce({ height: 24 })
    .mockResolvedValueOnce({ height: 0 });
  useThemeStore.setState({ statusBarHeight: 24 });
  renderHook(() => useSafeAreaInsets());
  act(() => {
    window.dispatchEvent(new Event('system-ui-changed'));
  });
  await waitFor(() => expect(useThemeStore.getState().statusBarHeight).toBe(0));
  await act(async () => {
    finishOld({ top: 24, right: 0, bottom: 32, left: 0 });
  });
  expect(useThemeStore.getState().safeAreaInsets).toEqual({ top: 0, right: 4, bottom: 0, left: 0 });
});
