import type { AppService } from '@/types/system';
import { invoke } from '@tauri-apps/api/core';
import { INVITATION_TTL, PROTOCOL, Link, makeTicket, readTicket } from './connection';
import { serveLibrary } from './library';
import { clearActiveLanDevice, getLocalLanDeviceId, setActiveLanDevice } from './deviceStore';

export interface Peer {
  key: string;
  name: string;
  deviceId: string;
  role: 'host' | 'guest';
  pc: RTCPeerConnection;
  state: 'pairing' | 'connected' | 'reconnecting' | 'closed';
  failure?: 'expired' | 'connection' | 'channel';
  link?: Link;
  expires: number;
}
interface ManagedPeer extends Peer {
  invitation: string;
  timer?: ReturnType<typeof setTimeout>;
  accepting?: boolean;
}

const RECONNECT_GRACE = 20_000;
const roleKey = 'lan-library-guest';
type RoleStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const memoryStorageValues = new Map<string, string>();
const memoryStorage: RoleStorage = {
  getItem: (key) => memoryStorageValues.get(key) ?? null,
  setItem: (key, value) => memoryStorageValues.set(key, value),
  removeItem: (key) => memoryStorageValues.delete(key),
};

function defaultRoleStorage(): RoleStorage {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {}
  return memoryStorage;
}

export function createLanSession(storage: () => RoleStorage = defaultRoleStorage) {
  const localDeviceId = getLocalLanDeviceId(storage());
  try {
    // The old "guest mode" hid the local library. Device snapshots replace it.
    storage().removeItem(roleKey);
  } catch {}
  const peers = new Map<string, ManagedPeer>();
  let androidHosting = false;
  const listeners = new Set<() => void>();
  const subscribe = (callback: () => void) => {
    listeners.add(callback);
    return () => {
      listeners.delete(callback);
    };
  };
  const notify = () => listeners.forEach((callback) => callback());
  const devices = (): Peer[] => [...peers.values()];
  const hasRole = (role: Peer['role']) => devices().some((peer) => peer.role === role);

  // The old guest mode (borrowing the host's whole library and hiding the
  // local one) is gone: paired shelves are merged into the local bookshelf.
  // Kept as a constant so the remaining call sites read as"no redirection".
  const usesHostLibrary = () => false;
  const leaveHostLibrary = () => {
    for (const peer of devices()) if (peer.role === 'guest') disconnect(peer);
    try {
      storage().removeItem(roleKey);
    } catch {}
    notify();
  };

  function disconnect(peer: Peer, failure?: Peer['failure']) {
    const current = peers.get(peer.key);
    if (current !== peer) return;
    peers.delete(peer.key);
    clearTimeout(current.timer);
    if (peer.deviceId) clearActiveLanDevice(peer.deviceId);
    peer.failure = failure;
    peer.state = 'closed';
    peer.link?.close();
    peer.pc.close();
    if (androidHosting && !hasRole('host')) {
      androidHosting = false;
      void invoke('plugin:native-bridge|set_lan_host_active', { active: false }).catch(
        console.warn,
      );
    }
    notify();
  }

  function create(
    role: Peer['role'],
    name: string,
    deviceId = '',
    invitation = crypto.randomUUID(),
    expires = Date.now() + INVITATION_TTL,
  ) {
    if (peers.size >= 16) throw new Error('Device limit reached');
    const pc = new RTCPeerConnection({ iceServers: [] });
    const peer: ManagedPeer = {
      key: crypto.randomUUID(),
      pc,
      role,
      name,
      deviceId,
      state: 'pairing',
      expires,
      invitation,
    };
    peers.set(peer.key, peer);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        disconnect(peer, 'connection');
      } else if (pc.connectionState === 'disconnected' && peer.state === 'connected') {
        peer.state = 'reconnecting';
        if (peer.deviceId) clearActiveLanDevice(peer.deviceId);
        peer.timer = setTimeout(() => disconnect(peer, 'connection'), RECONNECT_GRACE);
        notify();
      } else if (pc.connectionState === 'connected' && peer.state === 'reconnecting') {
        clearTimeout(peer.timer);
        peer.state = 'connected';
        publishActive(peer);
        notify();
      }
    };
    peer.timer = setTimeout(
      () => disconnect(peer, 'expired'),
      Math.min(INVITATION_TTL, expires - Date.now()),
    );
    notify();
    return peer;
  }

  function publishActive(peer: Peer) {
    if (!peer.deviceId || !peer.link || peer.state !== 'connected') return;
    setActiveLanDevice({
      deviceId: peer.deviceId,
      name: peer.name,
      link: peer.link,
      state: 'connected',
    });
  }

  function connect(peer: ManagedPeer, channel: RTCDataChannel, service?: AppService) {
    if (channel.label !== PROTOCOL || peer.state !== 'pairing' || peer.link) {
      channel.close();
      return;
    }
    peer.link = new Link(channel, service ? serveLibrary(service) : undefined);
    const ready = () => {
      if (peer.state !== 'pairing') return;
      if (Date.now() >= peer.expires) {
        disconnect(peer, 'expired');
        return;
      }
      clearTimeout(peer.timer);
      peer.state = 'connected';
      publishActive(peer);
      notify();
    };
    channel.addEventListener('close', () => disconnect(peer, 'channel'));
    channel.addEventListener('error', () => disconnect(peer, 'channel'));
    if (channel.readyState === 'open') ready();
    else channel.addEventListener('open', ready, { once: true });
  }

  async function invite(
    service: AppService,
    name: string,
  ): Promise<{ peer: Peer; ticket: string }> {
    if (usesHostLibrary() || hasRole('guest'))
      throw new Error('Switch to the local library before sharing');
    const peer = create('host', '');
    try {
      if (service.osPlatform === 'android' && !androidHosting) {
        androidHosting = true;
        await invoke('plugin:native-bridge|set_lan_host_active', { active: true });
      }
      peer.pc.ondatachannel = (event) => event.channel.close();
      connect(peer, peer.pc.createDataChannel(PROTOCOL), service);
      return {
        peer,
        ticket: await makeTicket(peer.pc, await peer.pc.createOffer(), {
          name,
          deviceId: localDeviceId,
          invitation: peer.invitation,
          expires: peer.expires,
        }),
      };
    } catch (e) {
      disconnect(peer);
      throw e;
    }
  }

  async function join(ticket: string, name: string): Promise<{ peer: Peer; ticket: string }> {
    if (hasRole('host')) throw new Error('End sharing before joining a library');
    const offer = readTicket(ticket, 'offer');
    const peer = create('guest', offer.name, offer.deviceId, offer.invitation, offer.expires);
    try {
      peer.pc.ondatachannel = (event) => connect(peer, event.channel);
      await peer.pc.setRemoteDescription(offer.description);
      return {
        peer,
        ticket: await makeTicket(peer.pc, await peer.pc.createAnswer(), {
          name,
          deviceId: localDeviceId,
          invitation: peer.invitation,
          expires: peer.expires,
        }),
      };
    } catch (e) {
      disconnect(peer);
      throw e;
    }
  }

  async function accept(peer: Peer, ticket: string) {
    const current = peers.get(peer.key);
    if (current !== peer || peer.role !== 'host' || Date.now() >= peer.expires)
      throw new Error('Invitation expired');
    if (
      peer.state !== 'pairing' ||
      current.accepting ||
      peer.pc.signalingState !== 'have-local-offer'
    )
      throw new Error('Invitation already accepted');
    const answer = readTicket(ticket, 'answer');
    if (answer.invitation !== current.invitation || answer.expires !== peer.expires)
      throw new Error('Reply does not match this invitation');
    current.accepting = true;
    try {
      await peer.pc.setRemoteDescription(answer.description);
    } finally {
      current.accepting = false;
    }
    if (peers.get(peer.key) !== peer) throw new Error('Disconnected');
    peer.name = answer.name;
    peer.deviceId = answer.deviceId;
    publishActive(peer);
    notify();
  }

  return {
    subscribe,
    devices,
    usesHostLibrary,
    leaveHostLibrary,
    disconnect,
    invite,
    join,
    accept,
  };
}

export const {
  subscribe,
  devices,
  usesHostLibrary,
  leaveHostLibrary,
  disconnect,
  invite,
  join,
  accept,
} = createLanSession();
