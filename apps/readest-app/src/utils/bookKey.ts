import { uniqueId } from './misc';

// LAN hashes contain a device UUID and an opaque book ID. A tagged view key
// keeps a raw hash distinguishable even when the book ID ends in "-suffix".
const LAN_VIEW_PREFIX = 'view:';

export function makeBookKey(hash: string): string {
  const prefix = hash.startsWith('lan:') ? LAN_VIEW_PREFIX : '';
  return `${prefix}${hash}-${uniqueId()}`;
}

export function getBookHashFromKey(keyOrId: string): string {
  if (keyOrId.startsWith(`${LAN_VIEW_PREFIX}lan:`)) {
    return keyOrId.slice(LAN_VIEW_PREFIX.length, keyOrId.lastIndexOf('-'));
  }
  if (keyOrId.startsWith('lan:')) return keyOrId;
  return keyOrId.split('-')[0]!;
}
