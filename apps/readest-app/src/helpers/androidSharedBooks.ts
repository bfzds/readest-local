type Batch = { id: string; files: string[] };
const batches: Batch[] = [];
let nextId = 0;
let navigate: ((id: string) => void) | undefined;

export function setSharedBookNavigation(callback?: (id: string) => void) {
  navigate = callback;
  if (batches[0]) navigate?.(batches[0].id);
}

export function enqueueSharedBooks(payload: { urls?: unknown }) {
  if (!Array.isArray(payload.urls)) return;
  const pending = new Set(batches.flatMap((batch) => batch.files));
  const files = [
    ...new Set(
      payload.urls.flatMap((url) => {
        if (typeof url !== 'string') return [];
        let path = url;
        if (url.startsWith('file://')) {
          try {
            const local = new URL(url);
            if (local.hostname) return [];
            path = decodeURIComponent(local.pathname);
          } catch {
            return [];
          }
        } else if (!url.startsWith('content://')) return [];
        return pending.has(path) ? [] : [path];
      }),
    ),
  ];
  if (!files.length) return;
  const batch = { id: String(++nextId), files };
  batches.push(batch);
  if (batches.length === 1) navigate?.(batch.id);
}

export function getSharedBookFiles(id: string) {
  return batches[0]?.id === id ? batches[0].files : [];
}

export function finishSharedBooks(id: string) {
  if (batches[0]?.id !== id) return false;
  batches.shift();
  if (batches[0]) navigate?.(batches[0].id);
  return !!batches.length;
}
