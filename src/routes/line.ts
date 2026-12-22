import { distanceM, greatCircle, type LatLng } from '../core/geo.ts';
import type { FallbackReason, RawRoute } from './types.ts';

/**
 * Straight line through the stops, for ferries and for trips no router can
 * find. Cut into short pieces so the sun is sampled all the way along.
 */
export function lineRoute(stops: LatLng[], fallback: FallbackReason): RawRoute {
  const coords: LatLng[] = [stops[0]];
  let total = 0;
  for (let i = 1; i < stops.length; i++) {
    const leg = distanceM(stops[i - 1], stops[i]);
    total += leg;
    // A piece every 2 km, but at least 20 and at most 400 per leg.
    const pieces = Math.min(400, Math.max(20, Math.round(leg / 2000)));
    coords.push(...greatCircle(stops[i - 1], stops[i], pieces).slice(1));
  }
  return { coords, source: 'line', approximate: true, distanceM: total, fallback };
}
