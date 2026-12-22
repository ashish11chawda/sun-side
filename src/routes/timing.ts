import { distanceM } from '../core/geo.ts';
import type { TimedPoint } from '../core/sunSide.ts';
import type { ModeInfo, RawRoute, TimedRoute } from './types.ts';

/** Best guess at the trip length in ms, for when no arrival time is given. */
export function estimateDurationMs(raw: RawRoute, mode: ModeInfo): number {
  if (raw.segSeconds) {
    const seconds = raw.segSeconds.reduce((sum, s) => sum + s, 0);
    if (seconds > 0) return seconds * 1000 * mode.roadFactor;
  }
  return (raw.distanceM / 1000 / mode.speedKmh) * 3_600_000;
}

/**
 * Attaches a time to every point of a route.
 *
 * The route is stretched to fit between departure and arrival: the router's
 * own segment times set the pace along the way where it has them, distance
 * does otherwise. Without an arrival time the trip length is estimated.
 */
export function timeRoute(raw: RawRoute, depart: Date, arrive: Date | null, mode: ModeInfo): TimedRoute {
  const { coords } = raw;
  const useSeconds = raw.segSeconds !== undefined && raw.segSeconds.some((s) => s > 0);

  const share: number[] = [];
  let shareTotal = 0;
  for (let i = 1; i < coords.length; i++) {
    const s = useSeconds ? raw.segSeconds![i - 1] : distanceM(coords[i - 1], coords[i]);
    share.push(s);
    shareTotal += s;
  }

  const arrivalEstimated = arrive === null;
  const durationMs = arrive ? arrive.getTime() - depart.getTime() : estimateDurationMs(raw, mode);
  const start = depart.getTime();

  const points: TimedPoint[] = [{ ...coords[0], t: start }];
  let done = 0;
  for (let i = 1; i < coords.length; i++) {
    done += share[i - 1];
    const fraction = shareTotal > 0 ? done / shareTotal : i / (coords.length - 1);
    points.push({ ...coords[i], t: start + durationMs * fraction });
  }

  return { ...raw, points, depart, arrive: new Date(start + durationMs), arrivalEstimated };
}
