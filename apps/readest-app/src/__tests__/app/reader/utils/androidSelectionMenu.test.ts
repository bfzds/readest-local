import { expect, it, vi } from 'vitest';
import {
  registerBookSelectionMenu,
  watchReaderSelectionMenu,
} from '@/app/reader/utils/androidSelectionMenu';
import { setSelectionSuppressed } from '@/utils/bridge';

vi.mock('@/utils/bridge', () => ({ setSelectionSuppressed: vi.fn(async () => {}) }));

it('suppresses the native menu only in book content and releases it on leaving the reader', () => {
  const doc = document.implementation.createHTMLDocument();
  const input = doc.createElement('input');
  doc.body.appendChild(input);
  const stop = watchReaderSelectionMenu('one');
  registerBookSelectionMenu(doc, 'one');
  const touch = (node: Node) => node.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  touch(doc.body);
  touch(input);
  touch(doc.body);
  touch(document.body);
  touch(doc.body);
  stop();
  expect(
    vi.mocked(setSelectionSuppressed).mock.calls.map(([request]) => request.suppressed),
  ).toEqual([true, false, true, false, true, false]);
});
