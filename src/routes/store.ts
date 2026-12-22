import type { LatLng } from '../core/geo.ts';
import type { RawRoute, Router } from './types.ts';

// Routes found this browser session, so the shared routing servers are asked
// once per trip. Outside a browser (tests, scripts) nothing is kept.

const PREFIX = 'sun-side:route:v1:';
/** Longer routes than this are not worth the storage; they are simply fetched again. */
const MAX_CHARS = 600_000;

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    // Storage can be blocked outright, as in some private windows.
    return null;
  }
}

export function routeKey(router: Router, stops: LatLng[]): string {
  return `${PREFIX}${router}:${stops.map((s) => `${s.lat.toFixed(4)},${s.lng.toFixed(4)}`).join(';')}`;
}

/** Coordinates to about a metre and times to a tenth of a second: all the precision the sun needs. */
export function pack(route: RawRoute): string {
  return JSON.stringify({
    c: route.coords.flatMap((p) => [Math.round(p.lat * 1e5), Math.round(p.lng * 1e5)]),
    s: route.segSeconds?.map((s) => Math.round(s * 10)),
    o: route.source,
    d: Math.round(route.distanceM),
  });
}

export function unpack(text: string): RawRoute | null {
  try {
    const data = JSON.parse(text) as { c: number[]; s?: number[]; o: RawRoute['source']; d: number };
    if (!Array.isArray(data.c) || data.c.length < 4) return null;
    const coords: LatLng[] = [];
    for (let i = 0; i + 1 < data.c.length; i += 2) coords.push({ lat: data.c[i] / 1e5, lng: data.c[i + 1] / 1e5 });
    return {
      coords,
      segSeconds: data.s?.map((s) => s / 10),
      source: data.o,
      approximate: false,
      distanceM: data.d,
    };
  } catch {
    return null;
  }
}

export function recall(key: string): RawRoute | null {
  const text = storage()?.getItem(key);
  return text ? unpack(text) : null;
}

export function remember(key: string, route: RawRoute): void {
  const text = pack(route);
  if (text.length > MAX_CHARS) return;
  try {
    storage()?.setItem(key, text);
  } catch {
    // Storage is full: the route will be fetched again next time.
  }
}
