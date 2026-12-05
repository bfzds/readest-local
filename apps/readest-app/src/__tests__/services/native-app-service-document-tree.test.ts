import { describe, expect, it, vi } from 'vitest';
import { open, remove } from '@tauri-apps/plugin-fs';
import type { ClosableFile } from '@/utils/file';
import { basename } from '@tauri-apps/api/path';
import { invoke } from '@tauri-apps/api/core';
import { NativeAppService, nativeFileSystem } from '@/services/nativeAppService';
import { getDocumentTreeName } from '@/utils/path';
import { copyURIToPath, listDocumentTree, selectDirectory } from '@/utils/bridge';

vi.mock('@tauri-apps/plugin-os', () => ({ type: () => 'android' }));
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  invoke: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/plugin-fs')>()),
  open: vi.fn(async () => ({ stat: async () => ({ size: 123 }), close: vi.fn() })),
  remove: vi.fn(async () => {}),
}));
vi.mock('@tauri-apps/api/path', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/path')>()),
  basename: vi.fn(),
  join: (...parts: string[]) => Promise.resolve(parts.join('/')),
  appCacheDir: async () => '/cache',
}));
vi.mock('@/utils/bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/bridge')>()),
  copyURIToPath: vi.fn(async () => ({ success: true })),
  listDocumentTree: vi.fn(),
  selectDirectory: vi.fn(),
}));

describe('Android document imports', () => {
  it('uses the original display name and separate cache files for same-named documents', async () => {
    const uris = ['content://sample.provider/document/1', 'content://sample.provider/document/2'];
    vi.mocked(basename).mockResolvedValue('100% %20.txt');
    const files = await Promise.all(uris.map((uri) => nativeFileSystem.openFile(uri, 'None')));
    expect(files.map((file) => file.name)).toEqual(['100% %20.txt', '100% %20.txt']);
    const copies = vi.mocked(copyURIToPath).mock.calls.map(([request]) => request);
    expect(copies.map((request) => request.uri)).toEqual(uris);
    expect(new Set(copies.map((request) => request.dst)).size).toBe(2);
    for (const { dst } of copies) {
      expect(dst).toMatch(/^\/cache\/document-[0-9a-f]+$/);
      expect(open).toHaveBeenCalledWith(dst, undefined);
    }
    await Promise.all(files.map((file) => (file as ClosableFile).close()));
  });

  it('releases only the closing handle’s private copy for concurrent opens of one URI', async () => {
    vi.mocked(remove).mockClear();
    const uri = 'content://sample.provider/document/3';
    const [a, b] = await Promise.all([
      nativeFileSystem.openFile(uri, 'None'),
      nativeFileSystem.openFile(uri, 'None'),
    ]);
    const [first, second] = vi
      .mocked(copyURIToPath)
      .mock.calls.slice(-2)
      .map(([request]) => request.dst);
    expect(first).not.toEqual(second);
    await Promise.all([(a as ClosableFile).close(), (a as ClosableFile).close()]);
    expect(remove).toHaveBeenCalledExactlyOnceWith(first);
    await (b as ClosableFile).close();
    expect(remove).toHaveBeenLastCalledWith(second);
  });

  it('removes a partial copy when the provider fails, leaving the original URI untouched', async () => {
    vi.mocked(remove).mockClear();
    vi.mocked(copyURIToPath).mockRejectedValueOnce(new Error('interrupted'));
    await expect(
      nativeFileSystem.openFile('content://sample.provider/document/4', 'None'),
    ).rejects.toThrow('interrupted');
    expect(remove).toHaveBeenCalledExactlyOnceWith(vi.mocked(copyURIToPath).mock.lastCall![0].dst);
  });

  it('scans the granted tree with its original opaque URI and keeps unknown sizes', async () => {
    const service = new NativeAppService();
    const uri = 'content://sample.provider/tree/root%3A42';
    vi.mocked(selectDirectory).mockResolvedValue({ uri, name: 'Books #1' });
    const selected = await service.selectDirectory('read');
    expect(getDocumentTreeName(selected)).toBe('Books #1');
    const file = { path: 'sub/book.pdf', uri: `${uri}/document/opaque-id`, size: null };
    vi.mocked(listDocumentTree).mockResolvedValue([file]);
    expect(await service.readDirectory(selected, 'None', ['pdf'])).toEqual([{ ...file, size: -1 }]);
    expect(listDocumentTree).toHaveBeenCalledWith(uri, ['pdf']);
    await service.allowPathsInScopes([selected], true);
    expect(invoke).not.toHaveBeenCalledWith('allow_paths_in_scopes', expect.anything());
    await expect(service.selectDirectory('write')).rejects.toThrow('writable local directory');
  });
});
