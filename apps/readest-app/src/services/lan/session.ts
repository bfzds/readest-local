import type { AppService } from '@/types/system';
import { INVITATION_TTL, PROTOCOL, Link, makeTicket, readTicket } from './connection';
import { serveLibrary } from './library';

export interface Peer {
  key: string;
  name: string;
  role: 'host' | 'guest';
  pc: RTCPeerConnection;
  state: 'pairing' | 'connected' | 'reconnecting' | 'closed';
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

export function createLanSession(storage: () => RoleStorage = () => localStorage) {
  const peers = new Map<string, ManagedPeer>();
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

  // Remember the chosen role across restarts: an interrupted client must never
  // silently fall back to importing into the local library.
  const usesHostLibrary = () => storage().getItem(roleKey) === 'yes';
  const leaveHostLibrary = () => {
    for (const peer of devices()) if (peer.role === 'guest') disconnect(peer);
    storage().removeItem(roleKey);
    notify();
  };

  function disconnect(peer: Peer) {
    const current = peers.get(peer.key);
    if (current !== peer) return;
    peers.delete(peer.key);
    clearTimeout(current.timer);
    peer.state = 'closed';
    peer.link?.close();
    peer.pc.close();
    notify();
  }

  function create(
    role: Peer['role'],
    name: string,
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
      state: 'pairing',
      expires,
      invitation,
    };
    peers.set(peer.key, peer);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        disconnect(peer);
      } else if (pc.connectionState === 'disconnected' && peer.state === 'connected') {
        peer.state = 'reconnecting';
        peer.timer = setTimeout(() => disconnect(peer), RECONNECT_GRACE);
        notify();
      } else if (pc.connectionState === 'connected' && peer.state === 'reconnecting') {
        clearTimeout(peer.timer);
        peer.state = 'connected';
        notify();
      }
    };
    peer.timer = setTimeout(() => disconnect(peer), Math.min(INVITATION_TTL, expires - Date.now()));
    notify();
    return peer;
  }

  function connect(peer: ManagedPeer, channel: RTCDataChannel, service?: AppService) {
    if (channel.label !== PROTOCOL || peer.state !== 'pairing' || peer.link) {
      channel.close();
      return;
    }
    peer.link = new Link(channel, service ? serveLibrary(service) : undefined);
    const ready = () => {
      if (peer.state !== 'pairing' || Date.now() >= peer.expires) {
        disconnect(peer);
        return;
      }
      try {
        if (peer.role === 'guest') storage().setItem(roleKey, 'yes');
      } catch {
        disconnect(peer);
        return;
      }
      clearTimeout(peer.timer);
      peer.state = 'connected';
      notify();
    };
    channel.addEventListener('close', () => disconnect(peer));
    channel.addEventListener('error', () => disconnect(peer));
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
      peer.pc.ondatachannel = (event) => event.channel.close();
      connect(peer, peer.pc.createDataChannel(PROTOCOL), service);
      return {
        peer,
        ticket: await makeTicket(peer.pc, await peer.pc.createOffer(), {
          name,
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
    const peer = create('guest', offer.name, offer.invitation, offer.expires);
    try {
      peer.pc.ondatachannel = (event) => connect(peer, event.channel);
      await peer.pc.setRemoteDescription(offer.description);
      return {
        peer,
        ticket: await makeTicket(peer.pc, await peer.pc.createAnswer(), {
          name,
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
