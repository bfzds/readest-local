import { createLanSession } from '@/services/lan/session';

export function createTestSession(persisted = new Map<string, string>()) {
  return createLanSession(() => ({
    getItem: (key) => persisted.get(key) ?? null,
    setItem: (key, value) => persisted.set(key, value),
    removeItem: (key) => persisted.delete(key),
  }));
}
