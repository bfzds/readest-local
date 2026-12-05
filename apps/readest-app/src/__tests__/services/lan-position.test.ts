import { beforeEach, describe, expect, it } from 'vitest';

import {
  chooseReadingPosition,
  compareReadingPositions,
  getLanClockOffset,
  nextReadingPosition,
  positionFromConfig,
  setLanClockOffset,
  type ReadingPosition,
} from '@/services/lan/position';

const position = (updatedAt: number, location: string, deviceId = 'a'): ReadingPosition => ({
  location,
  fraction: 0,
  updatedAt,
  deviceId,
  tieBreaker: deviceId,
  revision: `${updatedAt}:${deviceId}:${location}`,
});

describe('paired reading positions', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('uses the actual navigation time before chapter order', () => {
    const chapter20 = position(200, 'epubcfi(/6/42)');
    const earlierChapterButNewer = position(300, 'epubcfi(/6/18)');
    expect(chooseReadingPosition(chapter20, earlierChapterButNewer)).toBe(earlierChapterButNewer);
  });

  it('breaks equal timestamps identically on both devices', () => {
    const tablet = position(500, 'epubcfi(/6/18)', 'tablet');
    const computer = position(500, 'epubcfi(/6/42)', 'computer');
    expect(compareReadingPositions(tablet, computer)).toBeGreaterThan(0);
    expect(chooseReadingPosition(tablet, computer)).toBe(tablet);
    expect(chooseReadingPosition(computer, tablet)).toBe(tablet);
  });

  it('keeps the learning position as a pure config concern', () => {
    const config = positionFromConfig({
      location: 'epubcfi(/6/8)',
      progress: [8, 20],
      readingPositionUpdatedAt: 900,
      readingPositionDeviceId: 'tablet',
      readingPositionTieBreaker: 'tablet',
    });
    expect(config).toMatchObject({
      location: 'epubcfi(/6/8)',
      page: 8,
      total: 20,
      updatedAt: 900,
      deviceId: 'tablet',
    });
  });

  it('persists a clock offset for offline navigation', () => {
    setLanClockOffset('11111111-1111-4111-8111-111111111111', 5000);
    expect(getLanClockOffset('11111111-1111-4111-8111-111111111111')).toBe(5000);
  });

  it('never reuses an older timestamp for a faster local page turn', () => {
    const previousUpdatedAt = Date.now() + 60_000;
    const next = nextReadingPosition(
      { lanSource: { deviceId: 'tablet', deviceName: 'Tablet', bookId: 'b', syncedAt: 1 } },
      {
        location: 'a',
        progress: [1, 20],
        readingPositionUpdatedAt: previousUpdatedAt,
      },
      'b',
      [2, 20],
    );
    expect(next.readingPositionUpdatedAt).toBeGreaterThan(previousUpdatedAt);
    expect(next.readingPositionDeviceId).toBe('tablet');
  });
});
