import { emitTo, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getActiveLanDevice } from './deviceStore';

const REQUEST_EVENT = 'lan-device-proxy-request';
const RESPONSE_EVENT = 'lan-device-proxy-response';

interface ProxyRequest {
  requestId: string;
  sourceWindow: string;
  deviceId: string;
  op: string;
  args: Record<string, unknown>;
  timeoutMs: number;
}

interface ProxyResponse {
  requestId: string;
  result?: unknown;
  error?: string;
}

export function isLanHostWindow(): boolean {
  try {
    return getCurrentWindow().label === 'main';
  } catch {
    return false;
  }
}

export async function registerLanProxyHost(): Promise<() => void> {
  return listen<ProxyRequest>(REQUEST_EVENT, async ({ payload }) => {
    if (!payload?.requestId || !payload.sourceWindow) return;
    const response: ProxyResponse = { requestId: payload.requestId };
    try {
      const active = getActiveLanDevice(payload.deviceId);
      if (!active || active.state !== 'connected') throw new Error('Device is offline');
      response.result = await active.link.request(
        payload.op,
        payload.args,
        Math.min(30_000, Math.max(1_000, payload.timeoutMs || 15_000)),
      );
    } catch (error) {
      response.error = error instanceof Error ? error.message : String(error);
    }
    await emitTo(payload.sourceWindow, RESPONSE_EVENT, response);
  });
}

export async function requestLanProxy<T>(
  deviceId: string,
  op: string,
  args: Record<string, unknown> = {},
  timeoutMs = 15_000,
): Promise<T> {
  const response = new Promise<T>((resolve, reject) => {
    let unlisten: (() => void) | undefined;
    const requestId = crypto.randomUUID();
    const timer = setTimeout(async () => {
      unlisten?.();
      reject(new Error('Device proxy timed out'));
    }, timeoutMs);

    void listen<ProxyResponse>(RESPONSE_EVENT, (event) => {
      if (event.payload?.requestId !== requestId) return;
      clearTimeout(timer);
      unlisten?.();
      if (event.payload.error) reject(new Error(event.payload.error));
      else resolve(event.payload.result as T);
    }).then((dispose) => {
      unlisten = dispose;
      return emitTo('main', REQUEST_EVENT, {
        requestId,
        sourceWindow: getCurrentWindow().label,
        deviceId,
        op,
        args,
        timeoutMs,
      });
    });
  });
  return response;
}

export async function requestLanDevice<T>(
  deviceId: string,
  op: string,
  args: Record<string, unknown> = {},
  timeoutMs = 15_000,
): Promise<T> {
  const active = getActiveLanDevice(deviceId);
  if (active?.state === 'connected') {
    return active.link.request<T>(op, args, timeoutMs);
  }
  return requestLanProxy<T>(deviceId, op, args, timeoutMs);
}
