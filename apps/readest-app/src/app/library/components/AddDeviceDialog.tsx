'use client';

import { useEffect, useReducer, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import {
  accept,
  devices,
  disconnect,
  invite,
  join,
  subscribe,
  type Peer,
} from '@/services/lan/session';
import {
  loadLanDeviceLibraries,
  removeLanDeviceLibrary,
  upsertLanDeviceLibrary,
} from '@/services/lan/deviceStore';
import { syncLanDeviceLibrary } from '@/services/lan/deviceSync';

export default function AddDeviceDialog({
  close,
  notice,
  onDevicesChanged,
}: {
  close: () => void;
  notice: string;
  onDevicesChanged?: () => void;
}) {
  const _ = useTranslation();
  const { appService } = useEnv();
  const [, refresh] = useReducer((value: number) => value + 1, 0);
  useEffect(() => subscribe(refresh), []);

  const mobile = appService?.osPlatform === 'android' || appService?.osPlatform === 'ios';
  const [customName, setName] = useState<string>();
  const name = customName ?? (mobile ? _('Mobile device') : _('Computer'));
  const [role, setRole] = useState<Peer['role']>(mobile ? 'host' : 'guest');
  const [input, setInput] = useState('');
  const [ticket, setTicket] = useState('');
  const [pairingPeer, setPairingPeer] = useState<Peer>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [removeTarget, setRemoveTarget] = useState<string>();
  const [needsPowerAccess, setNeedsPowerAccess] = useState(false);
  const pairingStarted = useRef(false);
  const closing = useRef(false);

  useEffect(() => {
    if (role !== 'host' || appService?.osPlatform !== 'android') return;
    let live = true;
    const check = () => {
      void invoke<boolean>('plugin:native-bridge|lan_power_access', { request: false })
        .then((allowed) => {
          if (live) setNeedsPowerAccess(!allowed);
        })
        .catch(() => {});
    };
    check();
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
    };
  }, [appService?.osPlatform, role]);

  useEffect(() => {
    if (!pairingStarted.current || closing.current) return;
    const connected = devices().find(
      (peer) => peer.key === pairingPeer?.key && peer.state === 'connected' && !!peer.deviceId,
    );
    if (!connected) return;
    closing.current = true;
    void (async () => {
      if (connected.role === 'guest' && connected.link) {
        await syncLanDeviceLibrary(
          connected.link,
          { deviceId: connected.deviceId, name: connected.name },
          onDevicesChanged,
        );
      } else if (!loadLanDeviceLibraries().some((row) => row.deviceId === connected.deviceId)) {
        upsertLanDeviceLibrary({
          deviceId: connected.deviceId,
          name: connected.name,
          syncedAt: Date.now(),
          books: [],
          groups: [],
          covers: {},
        });
      }
      onDevicesChanged?.();
      close();
    })().catch((reason) => {
      closing.current = false;
      setError(reason instanceof Error ? reason.message : String(reason));
    });
  });

  const action = async (task: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await task();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const createInvitation = () =>
    action(async () => {
      if (!appService) return;
      pairingStarted.current = true;
      const next = await invite(appService, name);
      setPairingPeer(next.peer);
      setTicket(next.ticket);
      setInput('');
    });

  const joinInvitation = () =>
    action(async () => {
      pairingStarted.current = true;
      const next = await join(input, name);
      setPairingPeer(next.peer);
      setTicket(next.ticket);
      setInput('');
    });

  const acceptDevice = (peer: Peer) => {
    if (!input.trim()) return;
    void action(async () => {
      await accept(peer, input);
      setInput('');
      setTicket('');
    });
  };

  const copyTicket = () =>
    action(async () => {
      const { writeTextToClipboard } = await import('@/utils/clipboard');
      if (!(await writeTextToClipboard(ticket))) throw new Error('Copy failed');
    });

  const removeDevice = (deviceId: string) => {
    const peer = devices().find(
      (candidate) => candidate.deviceId === deviceId && candidate.state === 'connected',
    );
    if (peer) disconnect(peer);
    removeLanDeviceLibrary(deviceId);
    setRemoveTarget(undefined);
    onDevicesChanged?.();
    refresh();
  };

  const button = 'btn btn-sm';
  const snapshots = loadLanDeviceLibraries();
  const connected = new Map(
    devices()
      .filter((peer) => peer.deviceId)
      .map((peer) => [peer.deviceId, peer]),
  );
  const knownIds = [...new Set([...snapshots.map((row) => row.deviceId), ...connected.keys()])];
  const waitingHost = pairingPeer?.role === 'host' && pairingPeer.state === 'pairing' && !!ticket;
  const waitingGuest = pairingPeer?.role === 'guest' && !!ticket;

  return (
    <section
      role='dialog'
      aria-modal='true'
      aria-label={_('Add Device')}
      className='fixed inset-0 z-[130] overflow-y-auto bg-base-100 p-5'
    >
      <div className='mx-auto flex w-full max-w-2xl flex-col gap-4'>
        <header className='flex items-center justify-between gap-3'>
          <h2 className='text-xl font-semibold'>{_('Add Device')}</h2>
          <button className={button} onClick={close}>
            {_('Close')}
          </button>
        </header>

        {error && (
          <p role='alert' className='text-error'>
            {error}
          </p>
        )}
        {notice && (
          <p role='status' className='whitespace-pre-line break-words'>
            {notice}
          </p>
        )}
        {pairingPeer?.failure && (
          <p role='alert'>
            {pairingPeer.failure === 'expired'
              ? _('Invitation expired. Create a new invitation on the sharing device.')
              : _('The reading connection closed. Pair the devices again.')}
          </p>
        )}

        <div className='flex flex-wrap gap-2' role='group' aria-label={_('Device role')}>
          <button
            className={button}
            aria-pressed={role === 'host'}
            disabled={busy || pairingStarted.current}
            onClick={() => setRole('host')}
          >
            {_('Share books from this device')}
          </button>
          <button
            className={button}
            aria-pressed={role === 'guest'}
            disabled={busy || pairingStarted.current}
            onClick={() => setRole('guest')}
          >
            {_('Read from another device')}
          </button>
        </div>

        <label className='flex flex-col gap-1 text-sm'>
          {_('Device name')}
          <input
            className='input input-bordered'
            maxLength={64}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>

        {role === 'host' && (
          <div className='flex flex-col gap-2'>
            <p className='text-sm'>
              {_('Send an invitation to the reading device, then paste its reply here.')}
            </p>
            {needsPowerAccess && (
              <button
                className={button}
                onClick={() =>
                  void action(async () => {
                    const allowed = await invoke<boolean>('plugin:native-bridge|lan_power_access', {
                      request: true,
                    });
                    setNeedsPowerAccess(!allowed);
                  })
                }
              >
                {_('Allow sharing while the screen is off')}
              </button>
            )}
            {!ticket && (
              <button
                className={button}
                disabled={busy || !name.trim()}
                onClick={() => void createInvitation()}
              >
                {_('Create invitation')}
              </button>
            )}
            {ticket && (
              <label className='flex flex-col gap-1 text-sm'>
                {_('Send this invitation to the other device')}
                <textarea
                  readOnly
                  className='textarea textarea-bordered w-full'
                  value={ticket}
                  onFocus={(event) => event.target.select()}
                />
                <button className={button} onClick={() => void copyTicket()}>
                  {_('Copy')}
                </button>
              </label>
            )}
            {waitingHost && pairingPeer && (
              <div className='flex flex-col gap-2'>
                <textarea
                  className='textarea textarea-bordered'
                  aria-label={_('Paste connection message')}
                  placeholder={_('Paste connection message')}
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                />
                <button
                  className={button}
                  disabled={busy || !input.trim()}
                  onClick={() => acceptDevice(pairingPeer)}
                >
                  {_('Accept device')}
                </button>
              </div>
            )}
          </div>
        )}

        {role === 'guest' && (
          <div className='flex flex-col gap-2'>
            <p className='text-sm'>
              {_('Paste the invitation from the device where your books are stored.')}
            </p>
            <textarea
              className='textarea textarea-bordered'
              aria-label={_('Paste connection message')}
              placeholder={_('Paste connection message')}
              value={input}
              onChange={(event) => setInput(event.target.value)}
            />
            {!ticket && (
              <button
                className={button}
                disabled={busy || !name.trim() || !input.trim()}
                onClick={() => void joinInvitation()}
              >
                {_('Pair this device')}
              </button>
            )}
            {waitingGuest && (
              <label className='flex flex-col gap-1 text-sm'>
                {_('Send this reply to the library host')}
                <textarea
                  readOnly
                  className='textarea textarea-bordered w-full'
                  value={ticket}
                  onFocus={(event) => event.target.select()}
                />
                <button className={button} onClick={() => void copyTicket()}>
                  {_('Copy')}
                </button>
              </label>
            )}
          </div>
        )}

        <div className='flex flex-col gap-2'>
          <h3 className='font-semibold'>{_('Paired devices')}</h3>
          {knownIds.length === 0 ? (
            <p className='text-sm text-base-content/70'>{_('No paired devices')}</p>
          ) : (
            knownIds.map((deviceId) => {
              const live = connected.get(deviceId);
              const snapshot = snapshots.find((row) => row.deviceId === deviceId);
              const deviceName = live?.name || snapshot?.name || _('LAN device');
              return (
                <div
                  key={deviceId}
                  className='flex flex-wrap items-center gap-2 rounded border border-base-300 p-2'
                >
                  <span className='min-w-0 flex-1 truncate'>{deviceName}</span>
                  <span className='text-sm text-base-content/70'>
                    {live?.state === 'connected'
                      ? _('Connected')
                      : live?.state === 'reconnecting'
                        ? _('Reconnecting')
                        : _('Disconnected')}
                  </span>
                  {live && live.state !== 'pairing' && (
                    <button className={button} onClick={() => disconnect(live)}>
                      {_('Disconnect')}
                    </button>
                  )}
                  <button className={button} onClick={() => setRemoveTarget(deviceId)}>
                    {_('Remove device')}
                  </button>
                </div>
              );
            })
          )}
        </div>

        {removeTarget && (
          <div
            role='alertdialog'
            aria-label={_('Remove device')}
            className='rounded border border-error/40 bg-base-200 p-3'
          >
            <p>{_('Remove this device and its cached bookshelf from this app?')}</p>
            <div className='mt-2 flex gap-2'>
              <button className='btn btn-error btn-sm' onClick={() => removeDevice(removeTarget)}>
                {_('Remove')}
              </button>
              <button className={button} onClick={() => setRemoveTarget(undefined)}>
                {_('Cancel')}
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
