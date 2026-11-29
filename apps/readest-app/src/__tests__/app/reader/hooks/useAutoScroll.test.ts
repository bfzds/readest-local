import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useAutoScroll } from '@/app/reader/hooks/useAutoScroll';

const state = vi.hoisted(() => ({ speed: 100 }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getViewSettings: () => ({ scrolled: true, autoScrollSpeed: state.speed }),
    setAutoScrollEnabled: vi.fn(),
  }),
}));
vi.mock('@/helpers/settings', () => ({
  saveViewSettings: (_env: unknown, _book: string, _key: string, speed: number) => {
    state.speed = speed;
  },
}));
afterEach(cleanup);

it.each([
  [125, -1, 120],
  [100, 1, 105],
  [25, -1, 25],
  [500, 1, 500],
] as const)('adjusts saved speed %i by one panel step (%i) to %i', (initial, direction, expected) => {
  state.speed = initial;
  const { result } = renderHook(() => useAutoScroll('book', { current: null }));
  expect(result.current.speed).toBe(initial);
  act(() => result.current.adjustSpeed(direction));
  expect(result.current.speed).toBe(expected);
  expect(state.speed).toBe(expected);
});
