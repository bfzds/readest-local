import { expect, it, vi } from 'vitest';
import { selectTreeDocuments, openTreeDocument } from '@/app/library/utils/documentTreeImport';

it('reads numeric document IDs with the display filename, real size, and selected group mode', async () => {
  const scan = [
    { path: '2026-02-01/Author/nested/Title.txt', uri: 'content://provider/document/42', size: -1 },
  ];
  const [selected] = selectTreeDocuments('Shelf', scan, 'mirror', 4);
  expect(selected?.documentEntry?.groupName).toBe('Shelf/2026-02-01/Author/nested');
  expect(selectTreeDocuments('Shelf', scan, 'author', 4)[0]?.documentEntry?.groupName).toBe(
    'Shelf/Author',
  );
  expect(selectTreeDocuments('Shelf', scan, 'flat', 4)[0]?.documentEntry?.groupName).toBe('');
  const openFile = vi.fn(
    async (_uri: string, _base: string, name?: string) => new File(['text'], name!),
  );
  const file = await openTreeDocument({ openFile }, selected!.documentEntry!, selected!.name);
  expect(openFile).toHaveBeenCalledWith(scan[0]!.uri, 'None', 'Title.txt');
  expect(file?.name).toBe('Title.txt');
  expect(
    await openTreeDocument(
      { openFile },
      { ...selected!.documentEntry!, minSizeBytes: 5 },
      selected!.name,
    ),
  ).toBeNull();
});
