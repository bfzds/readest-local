import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import AddDeviceDialog from '@/app/library/components/AddDeviceDialog';

const test = vi.hoisted(() => ({
  removeDevice: vi.fn(),
  changed: vi.fn(),
}));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (value: string) => value }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { osPlatform: 'windows' } }),
}));
vi.mock('@/services/lan/session', () => ({
  accept: vi.fn(),
  devices: () => [],
  disconnect: vi.fn(),
  invite: vi.fn(),
  join: vi.fn(),
  subscribe: () => () => {},
}));
vi.mock('@/services/lan/deviceStore', () => ({
  loadLanDeviceLibraries: () => [
    {
      deviceId: 'device',
      name: 'Reading tablet',
      syncedAt: 1,
      books: [],
      groups: [],
      covers: {},
    },
  ],
  removeLanDeviceLibrary: test.removeDevice,
  upsertLanDeviceLibrary: vi.fn(),
}));
vi.mock('@/services/lan/deviceSync', () => ({ syncLanDeviceLibrary: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('uses the add-device dialog and keeps disconnected snapshots manageable', () => {
  render(<AddDeviceDialog close={() => {}} notice='' onDevicesChanged={test.changed} />);

  expect(screen.getByRole('heading', { name: 'Add Device' })).toBeTruthy();
  expect(screen.getByText('Reading tablet')).toBeTruthy();
  expect(screen.getByText('Disconnected')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Pair this device' }).hasAttribute('disabled')).toBe(
    true,
  );
  expect(
    screen.queryByText('Open a title to read. Your progress is saved on the sharing device.'),
  ).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Remove device' }));
  expect(screen.getByRole('alertdialog', { name: 'Remove device' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  expect(test.removeDevice).toHaveBeenCalledWith('device');
  expect(test.changed).toHaveBeenCalled();
});
