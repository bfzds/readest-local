import { expect, it } from 'vitest';
import type { AppService } from '@/types/system';
import { createTestSession } from './lan-test-session';

it('pairs two devices and propagates only the closed connection to its other endpoint', async () => {
  const service = {} as AppService;
  const host = createTestSession();
  const guestA = createTestSession();
  const guestB = createTestSession();
  try {
    const firstHost = await host.invite(service, 'Host');
    const secondHost = await host.invite(service, 'Host');
    const firstGuest = await guestA.join(firstHost.ticket, 'First guest');
    const secondGuest = await guestB.join(secondHost.ticket, 'Second guest');

    await expect(host.accept(firstHost.peer, secondGuest.ticket)).rejects.toThrow('does not match');
    await Promise.all([
      host.accept(firstHost.peer, firstGuest.ticket),
      host.accept(secondHost.peer, secondGuest.ticket),
    ]);
    await expect
      .poll(
        () => [firstHost, secondHost, firstGuest, secondGuest].map((result) => result.peer.state),
        { timeout: 5000 },
      )
      .toEqual(['connected', 'connected', 'connected', 'connected']);

    host.disconnect(firstHost.peer);
    await expect.poll(() => firstGuest.peer.state, { timeout: 5000 }).toBe('closed');
    expect(host.devices()).toEqual([secondHost.peer]);
    expect(guestB.devices()).toEqual([secondGuest.peer]);
    expect(secondGuest.peer.state).toBe('connected');
  } finally {
    for (const session of [host, guestA, guestB]) {
      for (const peer of session.devices()) session.disconnect(peer);
    }
  }
}, 30_000);
