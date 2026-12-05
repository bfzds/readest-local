import { setSelectionSuppressed } from '@/utils/bridge';

let owner: string | null = null;
const setOwner = (key: string | null) => {
  const suppressed = key !== null;
  const changed = suppressed !== (owner !== null);
  owner = key;
  if (changed) void setSelectionSuppressed({ target: 'menu', suppressed }).catch(console.warn);
};

export function registerBookSelectionMenu(doc: Document, key: string) {
  const update = (event: Event) => {
    const target = event.target as HTMLElement | null;
    const editable =
      target?.isContentEditable || target?.closest?.('input, textarea, select, [role="textbox"]');
    setOwner(editable ? null : key);
  };
  doc.addEventListener('pointerdown', update, true);
  doc.addEventListener('focusin', update, true);
}

export function watchReaderSelectionMenu(key: string) {
  const release = () => {
    if (owner === key) setOwner(null);
  };
  document.addEventListener('pointerdown', release, true);
  document.addEventListener('focusin', release, true);
  return () => {
    document.removeEventListener('pointerdown', release, true);
    document.removeEventListener('focusin', release, true);
    release();
  };
}
