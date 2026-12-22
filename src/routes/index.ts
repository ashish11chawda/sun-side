import { distanceM, type LatLng } from '../core/geo.ts';
import { nearbyStations } from '../places/photon.ts';
import { detourRatio, railRoute, trimSpurs } from './brouter.ts';
import { lineRoute } from './line.ts';
import { roadRoute } from './osrm.ts';
import { recall, remember, routeKey } from './store.ts';
import { NoRouteError, ServerError, type FallbackReason, type ModeInfo, type RawRoute } from './types.ts';

/** A train may wind, but a track route this much longer than the straight line took a wrong turn. */
const MAX_TRAIN_DETOUR = 2.5;
/** City lines are straighter; past this the stop was probably snapped to another line. */
const MAX_METRO_DETOUR = 1.6;
/** A metro route this close to the straight line is good enough to stop looking. */
const GOOD_METRO_DETOUR = 1.25;
/** How many station-node pairs to try for one metro trip, to go easy on the shared server. */
const MAX_METRO_TRIES = 5;

const isAbort = (err: unknown): boolean => err instanceof DOMException && err.name === 'AbortError';

function fallbackFor(err: unknown): FallbackReason {
  if (err instanceof NoRouteError) return 'no-route';
  if (err instanceof ServerError) return 'server';
  throw err;
}

async function trainRoute(stops: LatLng[], signal?: AbortSignal): Promise<RawRoute> {
  const route = await railRoute(stops, signal);
  if (detourRatio(route, stops) > MAX_TRAIN_DETOUR) throw new NoRouteError('Track route goes too far round.');
  return route;
}

/**
 * Metro and tram: an interchange has one station node per line, and BRouter
 * starts on whichever track is nearest the point it is given. So the other
 * nodes of both stations are tried too, and the most direct route wins.
 */
async function metroRoute(from: LatLng, to: LatLng, signal?: AbortSignal): Promise<RawRoute> {
  const candidates = async (point: LatLng): Promise<LatLng[]> => {
    try {
      const nodes = await nearbyStations(point, 0.6, signal);
      // The picked point is usually one of the nodes; asking for it twice wastes a try.
      return [point, ...nodes.filter((node) => distanceM(node, point) > 15).slice(0, 3)];
    } catch (err) {
      if (isAbort(err)) throw err;
      return [point];
    }
  };
  const [starts, ends] = await Promise.all([candidates(from), candidates(to)]);

  // The picked points first, then pairs in order of how far they stray from the picks.
  const pairs: Array<[LatLng, LatLng]> = [];
  for (let sum = 0; sum < starts.length + ends.length - 1; sum++) {
    for (let i = 0; i <= sum; i++) {
      if (i < starts.length && sum - i < ends.length) pairs.push([starts[i], ends[sum - i]]);
    }
  }

  let best: RawRoute | null = null;
  let bestRatio = Infinity;
  let lastError: unknown = new NoRouteError('No track found between these stations.');

  for (const pair of pairs.slice(0, MAX_METRO_TRIES)) {
    try {
      const route = trimSpurs(await railRoute(pair, signal));
      const ratio = detourRatio(route, [from, to]);
      if (ratio < bestRatio) {
        best = route;
        bestRatio = ratio;
      }
      if (ratio <= GOOD_METRO_DETOUR) break;
    } catch (err) {
      if (isAbort(err)) throw err;
      lastError = err;
      // A busy or failing server will not do better on the next pair.
      if (err instanceof ServerError) break;
    }
  }

  if (best && bestRatio <= MAX_METRO_DETOUR) return best;
  // The search was cut short by the server, so "no route" would be the wrong thing to report.
  if (lastError instanceof ServerError) throw lastError;
  if (best) throw new NoRouteError('Track route goes too far round.');
  throw lastError;
}

async function findRoute(mode: ModeInfo, stops: LatLng[], signal?: AbortSignal): Promise<RawRoute> {
  if (mode.router === 'road') return roadRoute(stops, signal);
  if (mode.router === 'rail') return trainRoute(stops, signal);
  // A via stop pins the line, so there is nothing to try in turn.
  if (stops.length > 2) return trainRoute(stops, signal);
  return metroRoute(stops[0], stops[stops.length - 1], signal);
}

/**
 * Finds the path for a trip. Never fails for want of a route: when the router
 * has none, or does not answer, the trip becomes a straight line marked approximate.
 * Routes found are kept for the browser session, so a reload or a changed
 * time does not ask the shared routing servers again.
 */
export async function planRoute(mode: ModeInfo, stops: LatLng[], signal?: AbortSignal): Promise<RawRoute> {
  if (mode.router === 'line') return lineRoute(stops, 'mode');
  const key = routeKey(mode.router, stops);
  const kept = recall(key);
  if (kept) return kept;
  try {
    const route = await findRoute(mode, stops, signal);
    remember(key, route);
    return route;
  } catch (err) {
    if (isAbort(err)) throw err;
    return lineRoute(stops, fallbackFor(err));
  }
}
