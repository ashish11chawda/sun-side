import type { LatLng } from '../core/geo.ts';
import { httpGet, lngLat, parseJson } from './http.ts';
import { NoRouteError, ServerError, type RawRoute } from './types.ts';

const OSRM = 'https://router.project-osrm.org/route/v1/driving';

interface OsrmResponse {
  code: string;
  routes?: Array<{
    distance: number;
    duration: number;
    geometry: { coordinates: Array<[number, number]> };
    legs: Array<{ annotation?: { duration: number[] } }>;
  }>;
}

/** Road route for buses, cabs and autos, with the time OSRM expects on each segment. */
export async function roadRoute(stops: LatLng[], signal?: AbortSignal): Promise<RawRoute> {
  const url = `${OSRM}/${stops.map(lngLat).join(';')}?overview=full&geometries=geojson&annotations=duration`;
  const res = await httpGet(url, 30_000, signal);
  // OSRM answers 400 with a JSON body when it has no route; anything else is the server's trouble.
  if (!res.ok && res.status !== 400) throw new ServerError(`Road routing server answered ${res.status}.`);
  return parseOsrm(parseJson<OsrmResponse>(res.text));
}

export function parseOsrm(json: OsrmResponse): RawRoute {
  const route = json.routes?.[0];
  if (json.code !== 'Ok' || !route || route.geometry.coordinates.length < 2) {
    throw new NoRouteError('No road route found.');
  }
  const coords = route.geometry.coordinates.map(([lng, lat]) => ({ lat, lng }));
  const segSeconds = route.legs.flatMap((leg) => leg.annotation?.duration ?? []);
  return {
    coords,
    // One duration per segment, or none at all: a mismatch means they cannot be lined up.
    segSeconds: segSeconds.length === coords.length - 1 ? segSeconds : undefined,
    source: 'osrm',
    approximate: false,
    distanceM: route.distance,
  };
}
