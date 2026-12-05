import { create } from 'zustand';

type Opening = { hash: string; startedAt: number; bookKey?: string };
export const useBookOpening = create<{ opening?: Opening; visible: boolean }>(() => ({
  visible: false,
}));
let timer: ReturnType<typeof setTimeout> | undefined;

export function beginOpening(hash: string, startedAt = Date.now(), bookKey?: string) {
  clearTimeout(timer);
  const opening = { hash, startedAt, bookKey };
  const remaining = 500 - (Date.now() - startedAt);
  useBookOpening.setState({ opening, visible: remaining <= 0 });
  if (remaining > 0) {
    timer = setTimeout(() => useBookOpening.setState({ visible: true }), remaining);
  }
  return opening;
}

export function finishOpening(opening?: Opening) {
  if (!opening || useBookOpening.getState().opening !== opening) return;
  clearTimeout(timer);
  useBookOpening.setState({ opening: undefined, visible: false });
}

export function finishOpeningView(bookKey: string) {
  const { opening } = useBookOpening.getState();
  if (opening?.bookKey === bookKey) finishOpening(opening);
}

export function readOpeningTime(value?: string | null) {
  const time = Number(value);
  return Number.isFinite(time) && time > 0 && time <= Date.now() ? time : undefined;
}

// Either the app shell or the reader may mount first. Only the first consumer
// should start the cross-window timer, especially after a fast first render.
export function takeOpeningTimeFromUrl() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('openingAt')) return undefined;
  const startedAt = readOpeningTime(url.searchParams.get('openingAt'));
  url.searchParams.delete('openingAt');
  window.history.replaceState(window.history.state, '', url);
  return startedAt;
}
