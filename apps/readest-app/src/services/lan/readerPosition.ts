import type { Book, BookConfig } from '@/types/book';
import {
  chooseReadingPosition,
  positionFromConfig,
  setLanClockOffset,
  type ReadingPosition,
} from './position';
import { requestLanDevice } from './proxy';

export async function calibrateLanClock(deviceId: string): Promise<void> {
  const startedAt = Date.now();
  const hostNow = await requestLanDevice<number>(deviceId, 'time', {}, 7000);
  const finishedAt = Date.now();
  if (!Number.isFinite(hostNow)) throw new Error('Invalid device time');
  setLanClockOffset(deviceId, hostNow - Math.round((startedAt + finishedAt) / 2));
}

export function forgetLanClockCalibration(): void {
  // Every sync calibrates again so reconnects use the current connection.
}

export function applyReadingPosition(config: BookConfig, position: ReadingPosition): BookConfig {
  return {
    ...config,
    location: position.location || config.location,
    progress:
      position.page !== undefined && position.total !== undefined
        ? [position.page, position.total]
        : config.progress,
    readingPositionUpdatedAt: position.updatedAt,
    readingPositionDeviceId: position.deviceId,
    readingPositionTieBreaker: position.tieBreaker,
  };
}

export async function syncLanReadingPosition(book: Book, config: BookConfig): Promise<BookConfig> {
  if (!book.lanSource) return config;
  const local = positionFromConfig(config);
  let remote: ReadingPosition;
  try {
    await calibrateLanClock(book.lanSource.deviceId);
    remote = await requestLanDevice<ReadingPosition>(
      book.lanSource.deviceId,
      'syncPosition',
      {
        id: book.lanSource.bookId,
        location: local.location,
        page: local.page,
        total: local.total,
        updatedAt: local.updatedAt,
        deviceId: local.deviceId,
        tieBreaker: local.tieBreaker,
      },
      15_000,
    );
  } catch {
    return config;
  }
  const winner = chooseReadingPosition(local, remote);
  return winner ? applyReadingPosition(config, winner) : config;
}

export async function pushLanReadingPosition(book: Book, config: BookConfig): Promise<void> {
  if (!book.lanSource) return;
  await calibrateLanClock(book.lanSource.deviceId);
  const position = positionFromConfig(config);
  await requestLanDevice<ReadingPosition>(
    book.lanSource.deviceId,
    'syncPosition',
    {
      id: book.lanSource.bookId,
      location: position.location,
      page: position.page,
      total: position.total,
      updatedAt: position.updatedAt,
      deviceId: position.deviceId,
      tieBreaker: position.tieBreaker,
    },
    10_000,
  );
}
