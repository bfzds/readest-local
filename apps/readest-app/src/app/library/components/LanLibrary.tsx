'use client';

import { useEffect, useReducer, useRef, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import type { FoliateView } from '@/types/view';
import { DocumentLoader } from '@/libs/document';
import { getStyles } from '@/utils/style';
import { getMaxInlineSize } from '@/utils/config';
import { sanitizerTransformer } from '@/services/transformers/sanitizer';
import {
  accept,
  devices,
  disconnect,
  invite,
  join,
  subscribe,
  usesHostLibrary,
  leaveHostLibrary,
  type Peer,
} from '@/services/lan/session';
import {
  HOST_READING,
  LAN_BOOK_ACCEPT_FORMATS,
  POSITION_CHANGED,
  UPLOAD_TOO_LARGE,
  listBooks,
  listGroups,
  openRemoteBook,
  uploadBook,
  type Entry,
  type Position,
} from '@/services/lan/library';
import type { Link } from '@/services/lan/connection';

function Reader({
  entry,
  peer,
  link,
  close,
}: {
  entry: Entry;
  peer: Peer;
  link: Link;
  close: () => void;
}) {
  const _ = useTranslation();
  const mount = useRef<HTMLDivElement>(null);
  const viewRef = useRef<FoliateView | null>(null);
  const flush = useRef<() => Promise<boolean>>(async () => true);
  const discard = useRef(false);
  const [error, setError] = useState('');
  const [unsaved, setUnsaved] = useState(false);
  useEffect(() => {
    type Relocation = { location: string; page: number; total: number };
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let inFlight: Promise<boolean> | undefined;
    let pending: Relocation | undefined;
    let attempted: Relocation | undefined;
    let revision = '';
    let savedLocation = '';
    let conflict = false;
    let release: (() => void) | undefined;
    const retry = () => {
      clearTimeout(timer);
      if (!disposed && peer.state === 'connected') timer = setTimeout(() => void save(), 3000);
    };
    const save = (): Promise<boolean> => {
      clearTimeout(timer);
      if (inFlight) return inFlight;
      if (conflict) return Promise.resolve(false);
      if (!pending || discard.current) return Promise.resolve(true);
      inFlight = (async () => {
        while (pending && !discard.current) {
          const next: Relocation = pending;
          try {
            if (peer.state !== 'connected') throw new Error('Disconnected');
            if (attempted) {
              const current = await link.request<Position>('position', { id: entry.id }, 7000);
              if (current.revision !== revision && current.location !== attempted.location)
                throw new Error(POSITION_CHANGED);
              revision = current.revision;
              savedLocation = current.location;
              attempted = undefined;
            }
            if (discard.current) return false;
            if (next.location !== savedLocation) {
              attempted = next;
              const saved = await link.request<Position>(
                'savePosition',
                {
                  id: entry.id,
                  revision,
                  ...next,
                },
                7000,
              );
              revision = saved.revision;
              savedLocation = saved.location;
              attempted = undefined;
            }
            if (pending === next) pending = undefined;
          } catch (e) {
            const reason = e instanceof Error ? e.message : String(e);
            conflict = reason === POSITION_CHANGED;
            if (!disposed) {
              setUnsaved(true);
              setError(
                conflict
                  ? _('Reading position changed on another device')
                  : reason === HOST_READING
                    ? _('Close the book on the host before syncing progress')
                    : _('Reading progress is waiting to sync'),
              );
            }
            if (reason === HOST_READING) attempted = undefined;
            if (!conflict) retry();
            return false;
          }
        }
        if (!disposed) setUnsaved(false);
        return true;
      })().then((saved) => {
        inFlight = undefined;
        if (saved && !disposed) setError('');
        return saved;
      });
      return inFlight;
    };
    flush.current = save;
    const unsubscribe = subscribe(() => {
      if (pending && !conflict) void save();
    });
    const background = () => {
      if (document.hidden) void save();
    };
    document.addEventListener('visibilitychange', background);
    void (async () => {
      const pos = await link.request<Position>('position', { id: entry.id });
      revision = pos.revision;
      savedLocation = pos.location;
      const file = await openRemoteBook(link, entry);
      release = () => {
        void file.close();
      };
      const { book } = await new DocumentLoader(file).open();
      await import('foliate-js/view.js');
      if (disposed) {
        await book.destroy?.();
        await file.close();
        return;
      }
      const view = document.createElement('foliate-view') as FoliateView;
      view.style.cssText = 'display:block;width:100%;height:100%';
      mount.current!.append(view);
      viewRef.current = view;
      const vs = useSettingsStore.getState().settings.globalViewSettings;
      const fixedLayout = book.rendition?.layout === 'pre-paginated';
      const blockScript = (e: Event) => {
        const detail = (e as CustomEvent).detail;
        if (detail.isScript) detail.allow = false;
      };
      const cleanMarkup = (e: Event) => {
        const detail = (e as CustomEvent).detail;
        if (['text/html', 'application/xhtml+xml', 'image/svg+xml'].includes(detail.type)) {
          detail.data = Promise.resolve(detail.data).then(async (raw) => {
            const content =
              raw instanceof Blob
                ? await raw.text()
                : typeof raw === 'string'
                  ? raw
                  : new TextDecoder().decode(raw);
            return sanitizerTransformer.transform({
              bookKey: entry.id,
              viewSettings: vs,
              userLocale: navigator.language,
              isFixedLayout: book.rendition?.layout === 'pre-paginated',
              content,
              transformers: ['sanitizer'],
            });
          });
        }
      };
      book.transformTarget?.addEventListener('load', blockScript);
      book.transformTarget?.addEventListener('data', cleanMarkup);
      release = () => {
        book.transformTarget?.removeEventListener('load', blockScript);
        book.transformTarget?.removeEventListener('data', cleanMarkup);
        view.close();
        view.remove();
        void file.close();
      };
      await view.open(book);
      if (disposed) return;
      view.renderer.setStyles?.(getStyles(vs));
      view.renderer.setAttribute('max-inline-size', `${getMaxInlineSize(vs)}px`);
      if (vs.scrolled) view.renderer.setAttribute('flow', 'scrolled');
      await view.init({ lastLocation: pos.location });
      view.addEventListener('relocate', (event) => {
        const { cfi, section, location } = (event as CustomEvent).detail;
        const progress = fixedLayout ? section : location;
        if (!cfi || !progress?.total) return;
        pending = {
          location: cfi,
          page: Math.min(progress.current + 1, progress.total),
          total: progress.total,
        };
        clearTimeout(timer);
        timer = setTimeout(save, 600);
      });
    })().catch((e) => {
      if (!disposed) setError(String(e));
    });
    return () => {
      disposed = true;
      void save();
      release?.();
      unsubscribe();
      document.removeEventListener('visibilitychange', background);
    };
  }, [_, entry, link, peer]);
  return (
    <div className='fixed inset-0 z-[140] flex flex-col bg-base-100'>
      <header className='flex gap-3 p-2 items-center'>
        <button
          className='btn btn-sm'
          onClick={async () => {
            if (await flush.current()) close();
          }}
        >
          {_('Back')}
        </button>
        {unsaved && (
          <button
            className='btn btn-sm'
            onClick={() => {
              discard.current = true;
              close();
            }}
          >
            {_('Leave without saving progress')}
          </button>
        )}
        <strong className='flex-1 truncate'>{entry.title}</strong>
        <button className='btn btn-sm' onClick={() => viewRef.current?.prev()}>
          {_('Previous Page')}
        </button>
        <button className='btn btn-sm' onClick={() => viewRef.current?.next()}>
          {_('Next Page')}
        </button>
      </header>
      {error && <p role='alert'>{error}</p>}
      <div className='min-h-0 flex-1' ref={mount} />
    </div>
  );
}

export default function LanLibrary({ close, notice }: { close: () => void; notice: string }) {
  const _ = useTranslation();
  const { appService } = useEnv();
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => subscribe(refresh), []);
  const [name, setName] = useState('');
  const [input, setInput] = useState('');
  const [ticket, setTicket] = useState('');
  const [peer, setPeer] = useState<Peer | undefined>(() =>
    devices().find((p) => p.role === 'guest' && p.state === 'connected'),
  );
  const [entries, setEntries] = useState<Entry[]>([]);
  const [entry, setEntry] = useState<Entry>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pct, setPct] = useState(0);
  const [editing, setEditing] = useState<Entry>();
  const [moving, setMoving] = useState<Entry>();
  const [removing, setRemoving] = useState<Entry>();
  const [groups, setGroups] = useState<Awaited<ReturnType<typeof listGroups>>>([]);
  const [groupId, setGroupId] = useState('');
  const [title, setTitle] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const guest = peer?.role === 'guest' && peer.state === 'connected' ? peer.link : undefined;
  const readingLink = peer?.role === 'guest' ? peer.link : undefined;
  const hosting = devices().some((p) => p.role === 'host');
  const joining = usesHostLibrary() || devices().some((p) => p.role === 'guest');
  useEffect(() => {
    let active = true;
    setEntries([]);
    if (guest)
      void listBooks(guest)
        .then((rows) => {
          if (active) setEntries(rows);
        })
        .catch((e) => {
          if (active) setError(String(e));
        });
    return () => {
      active = false;
    };
  }, [guest]);
  const action = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(
        e instanceof Error && e.message === UPLOAD_TOO_LARGE
          ? _('Each book can be up to 128 MiB')
          : String(e),
      );
    } finally {
      setBusy(false);
    }
  };
  const output = async (mode: 'host' | 'guest') => {
    if (!appService) return;
    const next = mode === 'host' ? await invite(appService, name) : await join(input, name);
    setPeer(next.peer);
    setTicket(next.ticket);
    setInput('');
  };
  const btn = 'btn btn-sm';
  return (
    <section
      role='dialog'
      aria-modal='true'
      aria-label={_('LAN Library')}
      className='fixed inset-0 z-[130] overflow-y-auto bg-base-100 p-5'
    >
      <div className='mx-auto flex max-w-2xl flex-col gap-3'>
        <header className='flex justify-between items-center'>
          <h2 className='text-xl font-semibold'>{_('LAN Library')}</h2>
          <button className={btn} onClick={close} disabled={joining}>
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
        {usesHostLibrary() && !guest && peer?.state !== 'pairing' && (
          <p role='status'>
            {peer?.state === 'reconnecting'
              ? _('Reconnecting')
              : _('Host disconnected. Pair again to access its library.')}
          </p>
        )}
        <input
          aria-label={_('Device name')}
          placeholder={_('Device name')}
          maxLength={64}
          className='input input-bordered'
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        {joining && (
          <button
            className={btn}
            onClick={() => {
              leaveHostLibrary();
              setPeer(undefined);
              setEntries([]);
            }}
          >
            {_('Switch to local library')}
          </button>
        )}
        {!joining && (
          <button
            disabled={busy || !name.trim()}
            className={btn}
            onClick={() => action(() => output('host'))}
          >
            {_('Share this library')}
          </button>
        )}
        <textarea
          className='textarea textarea-bordered'
          aria-label={_('Paste connection message')}
          placeholder={_('Paste connection message')}
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <div className='flex flex-wrap gap-2'>
          {!hosting && (
            <button
              disabled={busy || !name.trim() || !input.trim()}
              className={btn}
              onClick={() => action(() => output('guest'))}
            >
              {_('Join a library')}
            </button>
          )}
          {peer?.role === 'host' && peer.state === 'pairing' && (
            <button
              disabled={busy || !input.trim()}
              className={btn}
              onClick={() =>
                action(async () => {
                  await accept(peer, input);
                  setInput('');
                  setTicket('');
                })
              }
            >
              {_('Accept device')}
            </button>
          )}
        </div>
        {ticket && peer?.state === 'pairing' && (
          <label>
            {peer.role === 'host'
              ? _('Send this invitation to the other device')
              : _('Send this reply to the library host')}
            <textarea
              readOnly
              className='textarea textarea-bordered w-full'
              value={ticket}
              onFocus={(e) => e.target.select()}
            />
            <button
              className={btn}
              onClick={() =>
                action(async () => {
                  const { writeTextToClipboard } = await import('@/utils/clipboard');
                  if (!(await writeTextToClipboard(ticket))) throw new Error('Copy failed');
                })
              }
            >
              {_('Copy')}
            </button>
          </label>
        )}
        {devices().map((p) => (
          <div className='flex items-center gap-2' key={p.key}>
            <span className='flex-1'>
              {p.name || _('Waiting for device')} ·{' '}
              {p.state === 'connected'
                ? _('Connected')
                : p.state === 'reconnecting'
                  ? _('Reconnecting')
                  : _('Pairing')}
            </span>
            {p.role === 'guest' && p.state === 'connected' && (
              <button className={btn} onClick={() => setPeer(p)}>
                {_('Open')}
              </button>
            )}
            <button className={btn} onClick={() => disconnect(p)}>
              {_('Disconnect')}
            </button>
          </div>
        ))}
        {guest && (
          <>
            <div className='flex flex-wrap gap-2'>
              <button
                className={btn}
                disabled={busy}
                onClick={() => action(async () => setEntries(await listBooks(guest)))}
              >
                {_('Refresh')}
              </button>
              <button className={btn} disabled={busy} onClick={() => picker.current?.click()}>
                {_('Import to host')}
              </button>
            </div>
            <p className='text-sm'>{_('Each book can be up to 128 MiB')}</p>
            <input
              type='file'
              hidden
              accept={LAN_BOOK_ACCEPT_FORMATS}
              ref={picker}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file)
                  void action(async () => {
                    try {
                      await uploadBook(guest, file, setPct);
                      setEntries(await listBooks(guest));
                    } finally {
                      setPct(0);
                    }
                  });
              }}
            />
            {busy && pct > 0 && <progress value={pct} max={1} />}
            {entries.map((b) => (
              <div
                key={b.id}
                className='flex flex-wrap items-center gap-2 border-b border-base-300 py-2'
              >
                <button className='flex-1 text-start' onClick={() => setEntry(b)}>
                  {b.title}
                  <small className='block'>{[b.author, b.group].filter(Boolean).join(' · ')}</small>
                </button>
                <button
                  className={btn}
                  onClick={() => {
                    setEditing(b);
                    setTitle(b.title);
                  }}
                >
                  {_('Rename')}
                </button>
                <button
                  className={btn}
                  disabled={busy}
                  onClick={() =>
                    action(async () => {
                      const all = await listGroups(guest);
                      setGroups(all);
                      setGroupId(all.find((g) => g.name === b.group)?.id || '');
                      setMoving(b);
                    })
                  }
                >
                  {_('Move to group')}
                </button>
                <button className={btn} disabled={busy} onClick={() => setRemoving(b)}>
                  {_('Remove from host library')}
                </button>
              </div>
            ))}
            {editing && (
              <form
                className='flex gap-2'
                onSubmit={(e) => {
                  e.preventDefault();
                  void action(async () => {
                    await guest.request('rename', {
                      id: editing.id,
                      previous: editing.title,
                      title,
                    });
                    setEditing(undefined);
                    setEntries(await listBooks(guest));
                  });
                }}
              >
                <input
                  autoFocus
                  className='input input-bordered'
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
                <button disabled={busy} className={btn}>
                  {_('Save')}
                </button>
              </form>
            )}
            {moving && (
              <form
                className='flex flex-wrap gap-2'
                onSubmit={(e) => {
                  e.preventDefault();
                  void action(async () => {
                    await guest.request('move', {
                      id: moving.id,
                      groupId,
                      previous: moving.group || '',
                    });
                    setMoving(undefined);
                    setEntries(await listBooks(guest));
                  });
                }}
              >
                <select
                  value={groupId}
                  onChange={(e) => setGroupId(e.target.value)}
                  aria-label={_('Move to group')}
                  className='select select-bordered min-w-0'
                >
                  <option value=''>{_('Ungrouped')}</option>
                  {groups.map((group) => (
                    <option key={group.id} value={group.id}>
                      {group.name}
                    </option>
                  ))}
                </select>
                <button type='submit' className={btn} disabled={busy}>
                  {_('Save')}
                </button>
                <button type='button' className={btn} onClick={() => setMoving(undefined)}>
                  {_('Cancel')}
                </button>
              </form>
            )}
            {removing && (
              <div
                className='flex flex-wrap items-center gap-2'
                role='group'
                aria-label={_('Remove from host library')}
              >
                <p>{_('Remove this book from the shared list? Its files stay on the host.')}</p>
                <button
                  className='btn btn-error btn-sm'
                  disabled={busy}
                  onClick={() =>
                    action(async () => {
                      await guest.request('remove', { id: removing.id, previous: removing.title });
                      setRemoving(undefined);
                      setEntries(await listBooks(guest));
                    })
                  }
                >
                  {_('Confirm')}
                </button>
                <button className={btn} onClick={() => setRemoving(undefined)}>
                  {_('Cancel')}
                </button>
              </div>
            )}
          </>
        )}
        {entry && peer && readingLink && (
          <Reader entry={entry} peer={peer} link={readingLink} close={() => setEntry(undefined)} />
        )}
      </div>
    </section>
  );
}
