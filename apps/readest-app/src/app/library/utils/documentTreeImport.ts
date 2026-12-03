import type { SelectedFile } from '@/hooks/useFileSelector';
import type { AppService, FileItem } from '@/types/system';
import type { WatchedFolderMode } from '@/types/settings';
import { getFilename, getFolderImportGroupName } from '@/utils/path';

export const selectTreeDocuments = (
  folderName: string,
  files: FileItem[],
  mode: WatchedFolderMode,
  minSizeBytes: number,
): SelectedFile[] => {
  const base = `/${folderName}`;
  return files.flatMap(({ path, uri, size }) => {
    if (!uri) return [];
    return [
      {
        name: getFilename(path),
        documentEntry: {
          uri,
          size,
          minSizeBytes,
          groupName: getFolderImportGroupName(`${base}/${path}`, base, { mode }),
        },
      },
    ];
  });
};

export async function openTreeDocument(
  service: Pick<AppService, 'openFile'>,
  entry: NonNullable<SelectedFile['documentEntry']>,
  name?: string,
) {
  const file = await service.openFile(entry.uri, 'None', name);
  return file.size >= entry.minSizeBytes ? file : null;
}
