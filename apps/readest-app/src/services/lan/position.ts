import type { Book, BookConfig } from '@/types/book';
import { getLocalLanDeviceId } from './deviceStore';

const CLOCK_OFFSETS_KEY = 'readest-lan-clock-offsets-v1';

export interface ReadingPosition {
  location: string;
  fraction: number;
  page?: number;
  total?: number;
  updatedAt: number;
  deviceId: string;
  tieBreaker: string;
  revision: string;
}

type PositionFields = Pick<
  BookConfig,
  | 'location'
  | 'progress'
  | 'readingPositionUpdatedAt'
  | 'readingPositionDeviceId'
  | 'readingPositionTieBreaker'
>;

function storage(): Storage | undefined {
  return typeof localStorage === 'undefined' ? undefined : localStorage;
}

function readClockOffsets(): Record<string, number> {
  try {
    const parsed = JSON.parse(storage()?.getItem(CLOCK_OFFSETS_KEY) ?? '{}') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        ([deviceId, offset]) =>
          /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(deviceId) &&
          typeof offset === 'number' &&
          Number.isFinite(offset) &&
          Math.abs(offset) < 24 * 60 * 60 * 1000,
      ),
    );
  } catch {
    return {};
  }
}

export function getLanClockOffset(deviceId: string): number {
  return readClockOffsets()[deviceId] ?? 0;
}

export function setLanClockOffset(deviceId: string, offset: number): void {
  if (!Number.isFinite(offset) || Math.abs(offset) >= 24 * 60 * 60 * 1000) return;
  try {
    const offsets = readClockOffsets();
    offsets[deviceId] = offset;
    storage()?.setItem(CLOCK_OFFSETS_KEY, JSON.stringify(offsets));
  } catch {
    // A full/blocked localStorage still leaves the in-memory timestamp usable.
  }
}

export function localPositionDeviceId(): string {
  return getLocalLanDeviceId();
}

export function positionDeviceId(book: Pick<Book, 'lanSource'>): string {
  return book.lanSource?.deviceId || localPositionDeviceId();
}

export function positionClockNow(book: Pick<Book, 'lanSource'>): number {
  if (!book.lanSource) return Date.now();
  return Date.now() + getLanClockOffset(book.lanSource.deviceId);
}

function progressPage(config: Partial<PositionFields>): {
  page?: number;
  total?: number;
  fraction: number;
} {
  const page = config.progress?.[0];
  const total = config.progress?.[1];
  return {
    page,
    total,
    fraction: page && total ? Math.max(0, Math.min(1, page / total)) : 0,
  };
}

export function positionFromConfig(
  config: Partial<PositionFields>,
  fallback?: ReadingPosition,
): ReadingPosition {
  const location = config.location ?? fallback?.location ?? '';
  const { page, total, fraction } = progressPage(config);
  const updatedAt = config.readingPositionUpdatedAt ?? fallback?.updatedAt ?? 0;
  const deviceId = config.readingPositionDeviceId ?? fallback?.deviceId ?? '';
  const tieBreaker = config.readingPositionTieBreaker ?? fallback?.tieBreaker ?? deviceId;
  return {
    location,
    fraction: fraction || fallback?.fraction || 0,
    page: page ?? fallback?.page,
    total: total ?? fallback?.total,
    updatedAt,
    deviceId,
    tieBreaker,
    revision: `${updatedAt}:${deviceId}:${tieBreaker}:${location}`,
  };
}

export function compareReadingPositions(a: ReadingPosition, b: ReadingPosition): number {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt - b.updatedAt;
  if (a.tieBreaker !== b.tieBreaker) return a.tieBreaker.localeCompare(b.tieBreaker);
  if (a.deviceId !== b.deviceId) return a.deviceId.localeCompare(b.deviceId);
  return a.location.localeCompare(b.location);
}

export function chooseReadingPosition(
  a: ReadingPosition | undefined,
  b: ReadingPosition | undefined,
): ReadingPosition | undefined {
  if (!a) return b;
  if (!b) return a;
  return compareReadingPositions(a, b) >= 0 ? a : b;
}

export function hasReadingPosition(position: ReadingPosition): boolean {
  return !!position.location && position.updatedAt > 0;
}

export function nextReadingPosition(
  book: Pick<Book, 'lanSource'>,
  previous: Partial<PositionFields>,
  location: string,
  progress: [number, number],
): Pick<
  BookConfig,
  | 'location'
  | 'progress'
  | 'readingPositionUpdatedAt'
  | 'readingPositionDeviceId'
  | 'readingPositionTieBreaker'
> {
  const deviceId = positionDeviceId(book);
  const previousUpdatedAt = previous.readingPositionUpdatedAt ?? 0;
  const updatedAt = Math.max(positionClockNow(book), previousUpdatedAt + 1);
  return {
    location,
    progress,
    readingPositionUpdatedAt: updatedAt,
    readingPositionDeviceId: deviceId,
    readingPositionTieBreaker: deviceId,
  };
}

export function isPositionNavigationReason(reason: string | undefined): boolean {
  return (
    reason === 'page' ||
    reason === 'scroll' ||
    reason === 'snap' ||
    reason === 'anchor' ||
    reason === 'navigation' ||
    reason === 'container-scroll'
  );
}
