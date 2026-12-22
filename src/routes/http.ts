import { ServerError } from './types.ts';

export interface HttpResult {
  ok: boolean;
  status: number;
  text: string;
}

const cache = new Map<string, HttpResult>();
const MAX_CACHED = 60;

/**
 * GET with a timeout. Successful answers are kept for the session, so asking
 * for the same route or search twice costs the shared servers nothing.
 */
export async function httpGet(url: string, timeoutMs: number, signal?: AbortSignal): Promise<HttpResult> {
  const hit = cache.get(url);
  if (hit) return hit;

  // One controller for both the caller's abort and the timeout. AbortSignal.any and
  // AbortSignal.timeout would do this, but iPhones before iOS 17.4 lack the first.
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = (): void => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', onAbort);

  let result: HttpResult;
  try {
    const response = await fetch(url, { signal: controller.signal });
    // Reading the body is part of the request: a connection that drops half-way must fail the same way.
    result = { ok: response.ok, status: response.status, text: await response.text() };
  } catch {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    throw new ServerError(timedOut ? 'The server took too long to answer.' : 'Could not reach the server.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }

  if (result.ok) {
    if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value as string);
    cache.set(url, result);
  }
  return result;
}

export function parseJson<T>(text: string): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ServerError('The server sent an answer that could not be read.');
  }
}

/** Longitude,latitude with 5 decimals (about 1 metre), the order routing servers expect. */
export const lngLat = (p: { lat: number; lng: number }): string => `${p.lng.toFixed(5)},${p.lat.toFixed(5)}`;
