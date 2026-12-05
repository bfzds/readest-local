import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  INVITATION_TTL,
  PROTOCOL,
  Link,
  encodeBytes,
  readTicket,
  type Handler,
} from '@/services/lan/connection';
import type { AppService } from '@/types/system';
import { createTestSession } from './lan-test-session';

vi.mock('@/services/lan/library', () => ({
  serveLibrary: () => async () => undefined,
}));

const lanCandidate =
  'a=candidate:1 1 UDP 2122260223 d1bec4fb-f87c-4ebd-967b-4384263c5b0a.local 62345 typ host';
const applicationSdp = [
  'v=0',
  'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
  'a=fingerprint:sha-256 00',
  lanCandidate,
  '',
].join('\r\n');

class Channel extends EventTarget {
  label = PROTOCOL;
  readyState: RTCDataChannelState = 'connecting';
  send = vi.fn();
  close() {
    this.readyState = 'closed';
  }
  open() {
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }
  asDataChannel() {
    return this as unknown as RTCDataChannel;
  }
}

class Connection extends EventTarget {
  channel = new Channel();
  connectionState: RTCPeerConnectionState = 'new';
  iceGatheringState: RTCIceGatheringState = 'complete';
  signalingState: RTCSignalingState = 'stable';
  localDescription?: RTCSessionDescriptionInit;
  onconnectionstatechange?: () => void;
  ondatachannel?: (event: { channel: RTCDataChannel }) => void;
  createDataChannel() {
    return this.channel.asDataChannel();
  }
  async createOffer() {
    return { type: 'offer', sdp: applicationSdp };
  }
  async createAnswer() {
    return { type: 'answer', sdp: applicationSdp };
  }
  async setLocalDescription(description: RTCSessionDescriptionInit) {
    this.localDescription = description;
    if (description.type === 'offer') this.signalingState = 'have-local-offer';
  }
  async setRemoteDescription() {
    this.signalingState = 'stable';
  }
  close() {
    this.connectionState = 'closed';
  }
  setState(next: RTCPeerConnectionState) {
    this.connectionState = next;
    this.onconnectionstatechange?.();
  }
}

const sessions: ReturnType<typeof createTestSession>[] = [];
const newSession = (storage?: Map<string, string>) => {
  const session = createTestSession(storage);
  sessions.push(session);
  return session;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('RTCPeerConnection', Connection);
});

afterEach(() => {
  for (const session of sessions.splice(0)) {
    for (const peer of session.devices()) session.disconnect(peer);
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('LAN invitations', () => {
  it('keeps the mDNS candidate and presents one expiry for the invite and reply', async () => {
    const server = newSession();
    const client = newSession();
    const host = await server.invite({} as AppService, 'Host');
    const offer = readTicket(host.ticket, 'offer');
    expect(offer.description.sdp).toContain(lanCandidate);
    await vi.advanceTimersByTimeAsync(INVITATION_TTL - 100);
    const guest = await client.join(host.ticket, 'Guest');
    expect(readTicket(guest.ticket, 'answer')).toMatchObject({
      expires: offer.expires,
      invitation: offer.invitation,
    });
    await vi.advanceTimersByTimeAsync(100);
    expect([...server.devices(), ...client.devices()]).toEqual([]);
    expect(host.peer).toMatchObject({ failure: 'expired' });
    expect(guest.peer).toMatchObject({ failure: 'expired' });
    await expect(server.accept(host.peer, guest.ticket)).rejects.toThrow('expired');
    await expect(client.join(host.ticket, 'Guest')).rejects.toThrow('expired');
  });

  it('keeps the failure on the selected peer after freeing the connection for a retry', async () => {
    const tablet = newSession();
    const first = await tablet.invite({} as AppService, 'Tablet');
    (first.peer.pc as unknown as Connection).setState('failed');
    expect(first.peer).toMatchObject({ state: 'closed', failure: 'connection' });
    expect(tablet.devices()).toEqual([]);
    const next = await tablet.invite({} as AppService, 'Tablet');
    tablet.disconnect(next.peer);
    expect(next.peer.failure).toBeUndefined();
  });

  it('ignores a reply for another pending invitation and still accepts each correct reply', async () => {
    const host = newSession();
    const first = await host.invite({} as AppService, 'Host');
    const second = await host.invite({} as AppService, 'Host');
    const firstGuest = await newSession().join(first.ticket, 'First guest');
    const secondGuest = await newSession().join(second.ticket, 'Second guest');
    await expect(host.accept(first.peer, secondGuest.ticket)).rejects.toThrow('does not match');
    await host.accept(first.peer, firstGuest.ticket);
    await host.accept(second.peer, secondGuest.ticket);
    expect(first.peer.name).toBe('First guest');
    expect(second.peer.name).toBe('Second guest');
    await expect(host.accept(first.peer, firstGuest.ticket)).rejects.toThrow('already accepted');
  });

  it('filters nonlocal candidates while retaining a usable LAN candidate', () => {
    const publicCandidate = 'a=candidate:3 1 UDP 2122260223 192.0.2.4 62345 typ host';
    const value = {
      protocol: PROTOCOL,
      name: 'Guest',
      deviceId: crypto.randomUUID(),
      description: { type: 'offer', sdp: applicationSdp + publicCandidate + '\r\n' },
      expires: Date.now() + INVITATION_TTL,
      invitation: crypto.randomUUID(),
    };
    const decoded = readTicket(
      encodeBytes(new TextEncoder().encode(JSON.stringify(value))),
      'offer',
    );
    expect(decoded.description.sdp).toContain(lanCandidate);
    expect(decoded.description.sdp).not.toContain(publicCandidate);
  });
});

describe('LAN connections', () => {
  it('recovers a temporary interruption, then closes one timed-out guest independently', async () => {
    const host = newSession();
    const firstInvite = await host.invite({} as AppService, 'Host');
    const secondInvite = await host.invite({} as AppService, 'Host');
    const firstGuest = newSession();
    const secondGuest = newSession();
    const first = await firstGuest.join(firstInvite.ticket, 'First guest');
    const second = await secondGuest.join(secondInvite.ticket, 'Second guest');
    const firstPC = first.peer.pc as unknown as Connection;
    const secondPC = second.peer.pc as unknown as Connection;
    for (const pc of [firstPC, secondPC]) {
      pc.ondatachannel?.({ channel: pc.channel.asDataChannel() });
      pc.channel.open();
    }
    firstPC.setState('disconnected');
    expect(first.peer.state).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(10_000);
    firstPC.setState('connected');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(first.peer.state).toBe('connected');

    const pending = expect(first.peer.link?.request('list')).rejects.toThrow('Disconnected');
    firstPC.setState('disconnected');
    await vi.advanceTimersByTimeAsync(20_000);
    await pending;
    expect(first.peer.state).toBe('closed');
    expect(second.peer.state).toBe('connected');
    expect(secondGuest.devices()).toContain(second.peer);
    expect(firstGuest.usesHostLibrary()).toBe(false);
  });

  it('keeps the local library available while pairing and after restart', async () => {
    const service = {} as AppService;
    const storage = new Map<string, string>();
    const device = newSession(storage);
    const host = newSession();
    const invitation = await host.invite(service, 'Host');
    const sharing = await device.invite(service, 'Device');
    await expect(device.join(invitation.ticket, 'Device')).rejects.toThrow('End sharing');
    device.disconnect(sharing.peer);

    const guest = await device.join(invitation.ticket, 'Device');
    await expect(device.invite(service, 'Device')).rejects.toThrow('local library');
    const pc = guest.peer.pc as unknown as Connection;
    pc.ondatachannel?.({ channel: pc.channel.asDataChannel() });
    pc.channel.open();
    expect(device.usesHostLibrary()).toBe(false);
    device.disconnect(guest.peer);

    const restarted = newSession(storage);
    expect(restarted.devices()).toEqual([]);
    expect(restarted.usesHostLibrary()).toBe(false);
    await expect(restarted.invite(service, 'Device')).resolves.toHaveProperty('ticket');
  });

  it('rejects requests immediately when the remote channel closes and disposes once', async () => {
    const channel = new Channel();
    channel.open();
    const link = new Link(channel.asDataChannel());
    const pending = expect(link.request('list')).rejects.toThrow('Disconnected');
    channel.dispatchEvent(new Event('close'));
    await pending;

    const hostChannel = new Channel();
    const handler: Handler = Object.assign(async () => undefined, { dispose: vi.fn() });
    const hostLink = new Link(hostChannel.asDataChannel(), handler);
    hostLink.close();
    hostChannel.dispatchEvent(new Event('close'));
    expect(handler.dispose).toHaveBeenCalledTimes(1);
  });

  it('times out an unanswered request without closing its channel', async () => {
    const channel = new Channel();
    channel.open();
    const link = new Link(channel.asDataChannel());
    const pending = expect(link.request('list')).rejects.toThrow('Request timed out');
    const shorter = expect(link.request('savePosition', {}, 5000)).rejects.toThrow(
      'Request timed out',
    );
    await vi.advanceTimersByTimeAsync(5000);
    await shorter;
    await vi.advanceTimersByTimeAsync(85_000);
    await pending;
    expect(channel.readyState).toBe('open');
  });

  it('rejects an attempt to use the guest request API from the host', async () => {
    const channel = new Channel();
    channel.open();
    const link = new Link(channel.asDataChannel(), async () => undefined);
    await expect(link.request('list')).rejects.toThrow('guest connection');
    expect(channel.send).not.toHaveBeenCalled();
    expect(channel.readyState).toBe('open');
  });
});
