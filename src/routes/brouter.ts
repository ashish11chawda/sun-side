import { distanceM, pathLengthM, type LatLng } from '../core/geo.ts';
import { httpGet, lngLat, parseJson, type HttpResult } from './http.ts';
import { NoRouteError, ServerError, type RawRoute } from './types.ts';

const BROUTER = 'https://brouter.de/brouter';

interface BrouterResponse {
  features?: Array<{
    properties?: { 'track-length'?: string };
    geometry?: { coordinates: Array<[number, number, number?]> };
  }>;
}

/**
 * Track route from BRouter's rail profile, which follows main lines, light
 * rail, metro and tram track. Its travel times are not timetable times, so
 * only the path is kept.
 */
export async function railRoute(stops: LatLng[], signal?: AbortSignal): Promise<RawRoute> {
  const url = `${BROUTER}?lonlats=${stops.map(lngLat).join('|')}&profile=rail&alternativeidx=0&format=geojson`;
  let res = await httpGet(url, 60_000, signal);
  if (isBusy(res)) {
    // The shared server asks callers to come back later when it is loaded; once is polite.
    await pause(2500, signal);
    res = await httpGet(url, 60_000, signal);
  }
  if (!res.ok) {
    // BRouter reports "no track found", "island detected" and unmapped positions as 400 with a plain message.
    if (res.status === 400 && /no track|island|not mapped|position/i.test(res.text)) {
      throw new NoRouteError('No track found between these points.');
    }
    throw new ServerError(`Rail routing server answered ${res.status}.`);
  }
  return parseBrouter(parseJson<BrouterResponse>(res.text));
}

const isBusy = (res: HttpResult): boolean =>
  res.status === 403 || res.status === 429 || res.status >= 500 || /watchdog|retry later/i.test(res.text.slice(0, 200));

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    });
  });
}

export function parseBrouter(json: BrouterResponse): RawRoute {
  const feature = json.features?.[0];
  const raw = feature?.geometry?.coordinates;
  if (!raw || raw.length < 2) throw new NoRouteError('No track found between these points.');
  const coords = raw.map(([lng, lat]) => ({ lat, lng }));
  const length = Number(feature?.properties?.['track-length']);
  return {
    coords,
    source: 'brouter',
    approximate: false,
    distanceM: Number.isFinite(length) && length > 0 ? length : pathLengthM(coords),
  };
}

/** Straight-line distance through all the stops, in metres. */
export function beelineM(stops: LatLng[]): number {
  let total = 0;
  for (let i = 1; i < stops.length; i++) total += distanceM(stops[i - 1], stops[i]);
  return total;
}

/**
 * How many times longer than the straight line the track is. A high value
 * usually means BRouter snapped a stop to the wrong line and went the long way round.
 */
export function detourRatio(route: RawRoute, stops: LatLng[]): number {
  const beeline = beelineM(stops);
  return beeline > 0 ? route.distanceM / beeline : Infinity;
}

/** Two points this close are the same spot on the line: the up and down tracks run a few metres apart. */
const SAME_SPOT_M = 30;
const MIN_SPUR_M = 150;
const MAX_SPUR_M = 6000;

/**
 * Cuts out stretches where the route runs up a line and straight back again.
 * BRouter does this when a stop is snapped to the wrong line of an
 * interchange: it rides to the nearest crossover, reverses and returns. No
 * train does that, and the detour would be counted as sun on both sides.
 */
export function trimSpurs(route: RawRoute): RawRoute {
  const { coords } = route;
  const kept: LatLng[] = [];
  let i = 0;
  while (i < coords.length) {
    kept.push(coords[i]);
    let back = -1;
    let walked = 0;
    let walkedToBack = 0;
    for (let j = i + 1; j < coords.length && walked <= MAX_SPUR_M; j++) {
      walked += distanceM(coords[j - 1], coords[j]);
      if (j > i + 1 && walked >= MIN_SPUR_M && walked <= MAX_SPUR_M && distanceM(coords[i], coords[j]) < SAME_SPOT_M) {
        back = j;
        walkedToBack = walked;
      }
    }
    // Only a real out-and-back counts: the route must have strayed well away before returning.
    i = back > 0 && walkedToBack >= MIN_SPUR_M ? back : i + 1;
  }
  if (kept.length === coords.length) return route;
  return { ...route, coords: kept, distanceM: pathLengthM(kept) };
}
