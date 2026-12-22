import { getPosition } from 'suncalc';
import { bearingDeg, toRad, type LatLng } from './geo.ts';

export type Side = 'left' | 'right';

/** A place on the route and the moment (ms since epoch) you reach it. */
export interface TimedPoint extends LatLng {
  t: number;
}

export interface SkyPosition {
  /** Degrees clockwise from north. */
  azimuth: number;
  /** Degrees above the horizon; negative when below it. */
  altitude: number;
}

export type SkyFn = (date: Date, lat: number, lng: number) => SkyPosition;

/** A stretch of the route where the sun stays on one side (or is down). */
export interface SunRun {
  side: Side | 'none';
  /** Index of the first point of the stretch. */
  from: number;
  /** Index of the last point of the stretch. */
  to: number;
  startT: number;
  endT: number;
}

export type Reason =
  /** One side clearly gets less sun. */
  | 'clear'
  /** Both sides get about the same. */
  | 'balanced'
  /** The sun is up but mostly ahead, behind or overhead. */
  | 'little-side-sun'
  /** The sun is down for all, or nearly all, of the trip. */
  | 'night';

export interface SunSideResult {
  /** Where to sit to stay out of the sun. */
  recommendation: Side | 'either';
  reason: Reason;
  /** The side the sun mostly comes from, if it comes from a side at all. */
  sunnySide: Side | null;
  /** Share of the side-on sun that falls on the other side, 0-100. Null when either side is fine. */
  shadePct: number | null;
  /** Share of the side-on sun on the left, 0-1. Null when there is none. */
  leftShare: number | null;
  leftWeight: number;
  rightWeight: number;
  tripMs: number;
  /** Time with the sun above the horizon. */
  daylightMs: number;
  runs: SunRun[];
}

/** Below this difference between the sides (as a share of the total) the answer is "either". */
const BALANCED_MARGIN = 0.1;
const TEN_MINUTES_MS = 600_000;

/**
 * Works out which side of the vehicle the sun is on over a timed route.
 *
 * Each segment is weighted by its time, by how low the sun is (a high sun hits
 * the roof, not the window) and by how side-on it is to the direction of travel.
 */
export function analyseSunSide(points: TimedPoint[], sky: SkyFn = getPosition): SunSideResult {
  let leftWeight = 0;
  let rightWeight = 0;
  let daylightMs = 0;
  const runs: SunRun[] = [];

  // `prev` is the last point that was both somewhere new and later in time.
  let prev = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[prev];
    const b = points[i];
    const dt = b.t - a.t;
    if (dt <= 0 || (a.lat === b.lat && a.lng === b.lng)) continue;

    const mid = new Date(a.t + dt / 2);
    const sun = sky(mid, (a.lat + b.lat) / 2, (a.lng + b.lng) / 2);

    let side: Side | 'none' = 'none';
    if (sun.altitude > 0) {
      daylightMs += dt;
      const sideOn = Math.sin(toRad(sun.azimuth - bearingDeg(a, b)));
      const weight = dt * Math.cos(toRad(sun.altitude)) * Math.abs(sideOn);
      if (sideOn > 0) {
        side = 'right';
        rightWeight += weight;
      } else {
        side = 'left';
        leftWeight += weight;
      }
    }

    const last = runs[runs.length - 1];
    if (last && last.side === side) {
      last.to = i;
      last.endT = b.t;
    } else {
      runs.push({ side, from: prev, to: i, startT: a.t, endT: b.t });
    }
    prev = i;
  }

  const tripMs = points.length > 1 ? Math.max(0, points[points.length - 1].t - points[0].t) : 0;
  const total = leftWeight + rightWeight;
  const base = { leftWeight, rightWeight, tripMs, daylightMs, runs };

  if (total <= Math.min(0.03 * tripMs, TEN_MINUTES_MS)) {
    return {
      ...base,
      recommendation: 'either',
      reason: daylightMs < 0.05 * tripMs ? 'night' : 'little-side-sun',
      sunnySide: null,
      shadePct: null,
      leftShare: total > 0 ? leftWeight / total : null,
    };
  }

  const leftShare = leftWeight / total;
  const sunnySide: Side = rightWeight >= leftWeight ? 'right' : 'left';

  if (Math.abs(leftWeight - rightWeight) / total < BALANCED_MARGIN) {
    return { ...base, recommendation: 'either', reason: 'balanced', sunnySide, shadePct: null, leftShare };
  }

  return {
    ...base,
    recommendation: sunnySide === 'right' ? 'left' : 'right',
    reason: 'clear',
    sunnySide,
    shadePct: Math.round((Math.max(leftWeight, rightWeight) / total) * 100),
    leftShare,
  };
}
