import { expect, it, vi } from 'vitest';
import { CHUNK, encodeBytes, type Link } from '@/services/lan/connection';
import { openRemoteBook } from '@/services/lan/library';

it('reads only the requested window, overlaps round trips and preserves byte order', async () => {
  const size = CHUNK * 80;
  const start = CHUNK * 42;
  const end = start + CHUNK * 7 + 33;
  let active = 0;
  let peak = 0;
  let transferred = 0;
  const request = vi.fn(async (op: string, args: { start: number; end: number }) => {
    if (op === 'open') return { size };
    expect(op).toBe('read');
    expect(args.start).toBeGreaterThanOrEqual(start);
    expect(args.end).toBeLessThanOrEqual(end);
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, args.start === start ? 10 : 0));
    active--;
    transferred += args.end - args.start;
    return encodeBytes(new Uint8Array(args.end - args.start).fill(Math.floor(args.start / CHUNK)));
  });
  const file = await openRemoteBook({ request } as unknown as Link, {
    id: 'sample',
    title: 'Sample',
    format: 'EPUB',
    author: '',
  });
  const bytes = new Uint8Array(await file.fetchRangePart(start, end - 1));
  expect(transferred).toBe(end - start);
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThanOrEqual(4);
  expect(bytes.every((value, index) => value === Math.floor((start + index) / CHUNK))).toBe(true);
});
