// Signaling is exchanged directly by the user. No discovery, STUN or relay service.
export const PROTOCOL = 'readest-lan/3';
export const INVITATION_TTL = 300_000;
export const CHUNK = 8192;
const MAX_MESSAGE_LENGTH = 16_000;

function localCandidate(line: string) {
  const fields = line.trim().split(/\s+/);
  const address = fields[4]?.toLowerCase() ?? '';
  if (fields[6] !== 'typ' || fields[7] !== 'host') return false;
  if (/^[a-z0-9-]+\.local\.?$/.test(address)) return true;
  if (address.includes(':')) return /^(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(address);
  const octets = address.split('.');
  if (octets.length !== 4 || octets.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255))
    return false;
  const [first = 0, second = 0] = octets.map(Number);
  return (
    first === 10 ||
    (first === 192 && second === 168) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 169 && second === 254)
  );
}

function lanSdp(sdp: string) {
  const lines = sdp.split(/\r?\n/);
  const media = lines.filter((line) => line.startsWith('m='));
  if (
    media.length !== 1 ||
    !/^m=application \d+ (?:UDP\/)?DTLS\/SCTP /i.test(media[0] ?? '') ||
    !lines.some((line) => /^a=fingerprint:sha-256 /i.test(line))
  )
    throw new Error('Invalid invitation');
  if (!lines.some((line) => line.startsWith('a=candidate:') && localCandidate(line)))
    throw new Error('No LAN address');
  return lines
    .filter(
      (line) =>
        !line.startsWith('a=remote-candidates:') &&
        (!line.startsWith('a=candidate:') || localCandidate(line)),
    )
    .join('\r\n');
}
export function encodeBytes(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
}
export function decodeBytes(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}

interface Ticket {
  name: string;
  deviceId: string;
  description: RTCSessionDescriptionInit;
  expires: number;
  invitation: string;
}

export function readTicket(text: string, type: 'offer' | 'answer'): Ticket {
  if (text.length > 64000) throw new Error('Invalid invitation');
  let ticket;
  try {
    ticket = JSON.parse(new TextDecoder().decode(decodeBytes(text.trim())));
  } catch {
    throw new Error('Invalid invitation');
  }
  if (
    ticket?.protocol !== PROTOCOL ||
    ticket.description?.type !== type ||
    typeof ticket.description.sdp !== 'string' ||
    !Number.isFinite(ticket.expires) ||
    ticket.expires <= Date.now() ||
    typeof ticket.invitation !== 'string' ||
    !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(ticket.invitation) ||
    typeof ticket.name !== 'string' ||
    ticket.name.length > 64 ||
    !ticket.name.trim() ||
    typeof ticket.deviceId !== 'string' ||
    !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(ticket.deviceId)
  ) {
    throw new Error('Invalid or expired invitation');
  }
  return {
    name: ticket.name.trim(),
    deviceId: ticket.deviceId,
    description: { type, sdp: lanSdp(ticket.description.sdp) },
    expires: ticket.expires,
    invitation: ticket.invitation,
  };
}

export async function makeTicket(
  pc: RTCPeerConnection,
  description: RTCSessionDescriptionInit,
  ticket: Pick<Ticket, 'name' | 'deviceId' | 'invitation' | 'expires'>,
) {
  const name = ticket.name.trim().slice(0, 64);
  if (!name) throw new Error('Device name required');
  await pc.setLocalDescription(description);
  if (pc.iceGatheringState !== 'complete')
    await new Promise<void>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', changed);
        pc.removeEventListener('connectionstatechange', changed);
        if (pc.connectionState === 'closed') reject(new Error('Disconnected'));
        else resolve();
      };
      const changed = () => {
        if (pc.iceGatheringState === 'complete' || pc.connectionState === 'closed') finish();
      };
      const timer = setTimeout(finish, 6000);
      pc.addEventListener('icegatheringstatechange', changed);
      pc.addEventListener('connectionstatechange', changed);
      changed();
    });
  const local = pc.localDescription;
  if (!local) throw new Error('No LAN address');
  if (ticket.expires <= Date.now()) throw new Error('Invitation expired');
  return encodeBytes(
    new TextEncoder().encode(
      JSON.stringify({
        ...ticket,
        protocol: PROTOCOL,
        name,
        description: { type: local.type, sdp: lanSdp(local.sdp) },
      }),
    ),
  );
}

export type Handler = ((op: string, args: Record<string, unknown>) => Promise<unknown>) & {
  dispose?: () => void;
};

export class Link {
  private sequence = 0;
  private closed = false;
  private pending = new Map<
    number,
    { done: (result: unknown) => void; fail: (reason: Error) => void }
  >();
  constructor(
    private channel: RTCDataChannel,
    private handler?: Handler,
  ) {
    channel.onmessage = (event) => {
      void this.receive(event.data);
    };
    channel.addEventListener('close', () => this.close());
    channel.addEventListener('error', () => this.close());
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.channel.close();
    for (const task of this.pending.values()) task.fail(new Error('Disconnected'));
    this.pending.clear();
    this.handler?.dispose?.();
  }
  private send(value: unknown) {
    const message = JSON.stringify(value);
    if (message.length > MAX_MESSAGE_LENGTH || this.closed || this.channel.readyState !== 'open')
      throw new Error('Connection unavailable');
    this.channel.send(message);
  }
  private async receive(data: unknown) {
    if (this.closed) return;
    if (typeof data !== 'string' || data.length > MAX_MESSAGE_LENGTH) return this.close();
    try {
      const message = JSON.parse(data);
      if (!Number.isSafeInteger(message?.id) || message.id < 1) return this.close();
      if (this.handler) {
        if (
          typeof message.op !== 'string' ||
          !message.args ||
          typeof message.args !== 'object' ||
          Array.isArray(message.args)
        )
          return this.close();
        try {
          const value = await this.handler(message.op, message.args ?? {});
          if (!this.closed) this.send({ id: message.id, value });
        } catch (error) {
          if (this.closed) return;
          // Host filesystem exceptions can contain private paths.
          this.send({
            id: message.id,
            error: error instanceof RequestError ? error.message : 'Host operation failed',
          });
        }
      } else {
        if ('op' in message) return this.close();
        const task = this.pending.get(message.id);
        if (!task) return;
        this.pending.delete(message.id);
        if (message.error) task.fail(new Error(String(message.error)));
        else task.done(message.value);
      }
    } catch {
      this.close();
    }
  }
  request<T>(op: string, args: Record<string, unknown> = {}, timeoutMs = 90_000): Promise<T> {
    if (this.handler) return Promise.reject(new Error('Requests require a guest connection'));
    if (this.closed) return Promise.reject(new Error('Disconnected'));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Request timed out'));
      }, timeoutMs);
      this.pending.set(id, {
        done: (v) => {
          clearTimeout(timer);
          resolve(v as T);
        },
        fail: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      try {
        this.send({ id, op, args });
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }
}
export class RequestError extends Error {}
