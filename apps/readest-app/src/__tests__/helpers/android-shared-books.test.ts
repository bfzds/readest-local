import { expect, it, vi } from 'vitest';
import {
  enqueueSharedBooks,
  finishSharedBooks,
  getSharedBookFiles,
  setSharedBookNavigation,
} from '@/helpers/androidSharedBooks';

it('delivers cold and warm shares in order without replaying pending files', () => {
  const navigate = vi.fn<(id: string) => void>();
  const uri = 'content://provider/document/1';
  enqueueSharedBooks({ urls: [uri, uri, 'readest://book/123'] });
  setSharedBookNavigation(navigate);
  const first = navigate.mock.lastCall![0];
  expect(getSharedBookFiles(first)).toEqual([uri]);
  enqueueSharedBooks({ urls: [uri, 'file:///books/a%20b.epub'] });
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(finishSharedBooks(first)).toBe(true);
  const second = navigate.mock.lastCall![0];
  expect(getSharedBookFiles(first)).toEqual([]);
  expect(getSharedBookFiles(second)).toEqual(['/books/a b.epub']);
  expect(finishSharedBooks(second)).toBe(false);
  setSharedBookNavigation();
});
