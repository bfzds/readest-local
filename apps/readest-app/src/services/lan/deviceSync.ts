import type { Link } from './connection';
import {
  loadLanDeviceLibraries,
  upsertLanDeviceLibrary,
  type LanDeviceLibrary,
} from './deviceStore';
import { listBooks, listGroups } from './library';

interface DeviceIdentity {
  deviceId: string;
  name: string;
}

const COVER_BATCH = 4;
const MAX_COVERS = 80;

export async function syncLanDeviceLibrary(
  link: Link,
  device: DeviceIdentity,
  onUpdate?: () => void,
): Promise<LanDeviceLibrary> {
  const previous = loadLanDeviceLibraries().find((row) => row.deviceId === device.deviceId);
  const [books, groups] = await Promise.all([listBooks(link), listGroups(link)]);
  const snapshot = upsertLanDeviceLibrary({
    deviceId: device.deviceId,
    name: device.name,
    syncedAt: Date.now(),
    books,
    groups,
    covers: previous?.covers ?? {},
  })[0]!;
  onUpdate?.();

  const missing = books
    .filter((book) => book.thumbnail && !snapshot.covers[book.id])
    .slice(0, MAX_COVERS);
  if (missing.length === 0) return snapshot;

  void (async () => {
    let latest = snapshot;
    for (let index = 0; index < missing.length; index += COVER_BATCH) {
      if (!loadLanDeviceLibraries().some((row) => row.deviceId === device.deviceId)) return;
      const batch = missing.slice(index, index + COVER_BATCH);
      const covers = await Promise.all(
        batch.map((book) =>
          link.request<string | null>('cover', { id: book.id }, 15_000).catch(() => undefined),
        ),
      );
      const nextCovers = { ...latest.covers };
      covers.forEach((cover, offset) => {
        const id = batch[offset]?.id;
        if (id && cover) nextCovers[id] = cover;
      });
      latest = upsertLanDeviceLibrary({ ...latest, covers: nextCovers })[0]!;
      onUpdate?.();
    }
  })();

  return snapshot;
}
