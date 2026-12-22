import { afterEach, describe, expect, it, vi } from 'vitest';
import { httpGet } from './http.ts';
import { ServerError } from './types.ts';

afterEach(() => vi.unstubAllGlobals());

let n = 0;
/** A fresh address each time, so the session cache never answers for the server. */
const url = (): string => `https://example.test/${n++}`;

describe('httpGet', () => {
  it('returns the body and keeps a good answer for the session', async () => {
    const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const address = url();
    expect((await httpGet(address, 1000)).text).toBe('{"ok":true}');
    await httpGet(address, 1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not keep an error answer', async () => {
    const fetchMock = vi.fn(async () => new Response('busy', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    const address = url();
    expect((await httpGet(address, 1000)).status).toBe(503);
    await httpGet(address, 1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports a server error when the server cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    await expect(httpGet(url(), 1000)).rejects.toBeInstanceOf(ServerError);
  });

  it('reports a server error when the connection drops while the body is read', async () => {
    const broken = { ok: true, status: 200, text: () => Promise.reject(new TypeError('network error')) };
    vi.stubGlobal('fetch', vi.fn(async () => broken));
    await expect(httpGet(url(), 1000)).rejects.toBeInstanceOf(ServerError);
  });

  it('gives up after the timeout', async () => {
    const hang = (_: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    vi.stubGlobal('fetch', vi.fn(hang));
    await expect(httpGet(url(), 20)).rejects.toThrow('took too long');
  });

  it('passes on the caller cancelling as an abort, not a server error', async () => {
    const hang = (_: string, init: RequestInit) =>
      new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    vi.stubGlobal('fetch', vi.fn(hang));
    const controller = new AbortController();
    const pending = httpGet(url(), 1000, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('works without AbortSignal.any, as on older iPhones', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));
    const any = AbortSignal.any;
    // @ts-expect-error removing a method that older browsers lack
    delete AbortSignal.any;
    try {
      expect((await httpGet(url(), 1000, new AbortController().signal)).text).toBe('ok');
    } finally {
      AbortSignal.any = any;
    }
  });
});
