const pendingWrites = new Map<string, Promise<void>>();

export async function withBookProgressLock<T>(
  hash: string,
  operation: () => Promise<T>,
): Promise<T> {
  const name = `readest-book-progress:${hash}`;
  if (typeof navigator !== 'undefined' && navigator.locks) {
    return navigator.locks.request(name, operation);
  }
  const previous = pendingWrites.get(hash) ?? Promise.resolve();
  const result = previous.then(operation);
  const tail = result.then(
    () => {},
    () => {},
  );
  pendingWrites.set(hash, tail);
  void tail.then(() => {
    if (pendingWrites.get(hash) === tail) pendingWrites.delete(hash);
  });
  return result;
}
