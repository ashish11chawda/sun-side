import { getPosition, getTimes } from 'suncalc';
import { norm360, toRad } from './geo.ts';
import type { SkyFn } from './sunSide.ts';
import { IST_OFFSET_MIN, istDate } from './time.ts';

/** Where a body is in the sky at one moment of an Indian civil day. */
export interface SkySample {
  /** Minutes since midnight IST. */
  minutes: number;
  /** Degrees clockwise from north. */
  azimuth: number;
  /** Degrees above the horizon; negative when below it. */
  altitude: number;
}

export interface DayPath {
  /** YYYY-MM-DD, an Indian civil day. */
  date: string;
  /** Stretches of the day with the body above the horizon, each ready to draw as one line. */
  arcs: SkySample[][];
  /** The body at each whole hour it is above the horizon. */
  hours: SkySample[];
  rise: SkySample | null;
  set: SkySample | null;
  /** The highest point of the day. */
  peak: SkySample;
}

const STEP_MIN = 5;

/** Rise and set times as minutes since midnight IST, when they happen on that day. */
export interface RiseSet {
  rise: number | null;
  set: number | null;
}

function sample(sky: SkyFn, date: string, minutes: number, lat: number, lng: number): SkySample {
  const at = new Date(istDate(date).getTime() + minutes * 60_000);
  const { azimuth, altitude } = sky(at, lat, lng);
  return { minutes, azimuth: norm360(azimuth), altitude };
}

/**
 * The path of a body across the sky over one Indian civil day. `sky` gives
 * its position and `riseSet` its rise and set, so the moon can reuse this.
 */
export function buildDayPath(date: string, lat: number, lng: number, sky: SkyFn, riseSet: RiseSet): DayPath {
  const at = (minutes: number): SkySample => sample(sky, date, minutes, lat, lng);

  const arcs: SkySample[][] = [];
  let current: SkySample[] | null = null;
  let peak = at(0);
  for (let m = 0; m <= 1440; m += STEP_MIN) {
    const s = at(m);
    if (s.altitude > peak.altitude) peak = s;
    if (s.altitude > 0) {
      if (!current) {
        current = [];
        arcs.push(current);
      }
      current.push(s);
    } else {
      current = null;
    }
  }

  // Extend each arc to the exact rise and set moments, so it starts and ends on the horizon.
  const onHorizon = (minutes: number): SkySample => ({ ...at(minutes), altitude: 0 });
  for (const arc of arcs) {
    const first = arc[0].minutes;
    const last = arc[arc.length - 1].minutes;
    const { rise, set } = riseSet;
    if (rise !== null && rise < first && first - rise <= 2 * STEP_MIN) arc.unshift(onHorizon(rise));
    if (set !== null && set > last && set - last <= 2 * STEP_MIN) arc.push(onHorizon(set));
  }

  const hours: SkySample[] = [];
  for (let h = 0; h < 24; h++) {
    const s = at(h * 60);
    if (s.altitude > 0) hours.push(s);
  }

  // Sharpen the peak to the minute around the best 5-minute sample.
  for (let m = Math.max(0, peak.minutes - STEP_MIN); m <= Math.min(1440, peak.minutes + STEP_MIN); m++) {
    const s = at(m);
    if (s.altitude > peak.altitude) peak = s;
  }

  return {
    date,
    arcs: arcs.filter((arc) => arc.length > 1),
    hours,
    rise: riseSet.rise === null ? null : onHorizon(riseSet.rise),
    set: riseSet.set === null ? null : onHorizon(riseSet.set),
    peak,
  };
}

/** Minutes since midnight IST of an instant, or null if it falls outside the given day. */
function minutesInDay(date: string, instant: Date | null | undefined): number | null {
  if (!instant) return null;
  const minutes = (instant.getTime() - istDate(date).getTime()) / 60_000;
  return minutes >= 0 && minutes <= 1440 ? minutes : null;
}

/** The sun's path over one Indian civil day at a point. */
export function sunDayPath(date: string, lat: number, lng: number): DayPath {
  const times = getTimes(istDate(date, '12:00'), lat, lng, 0, IST_OFFSET_MIN);
  return buildDayPath(date, lat, lng, getPosition, {
    rise: minutesInDay(date, times.sunrise),
    set: minutesInDay(date, times.sunset),
  });
}

/** The sun at one moment of an Indian civil day. */
export function sunAt(date: string, minutes: number, lat: number, lng: number): SkySample {
  return sample(getPosition, date, minutes, lat, lng);
}

/**
 * Where a sky position sits on a flat dial of the given radius: the centre is
 * straight up, the rim is the horizon, north is up. Screen y grows downward.
 */
export function dialXY(azimuth: number, altitude: number, radius: number): { x: number; y: number } {
  const r = radius * (1 - Math.max(0, Math.min(90, altitude)) / 90);
  return { x: r * Math.sin(toRad(azimuth)), y: -r * Math.cos(toRad(azimuth)) };
}

export interface Shadow {
  /** The way shadows point, degrees clockwise from north. */
  direction: number;
  /** Shadow length as a multiple of the height of the thing casting it. */
  lengthRatio: number;
}

/** The shadow cast on flat ground, or null when the body is down. */
export function shadowOf(s: SkySample): Shadow | null {
  if (s.altitude <= 0) return null;
  return { direction: norm360(s.azimuth + 180), lengthRatio: 1 / Math.tan(toRad(s.altitude)) };
}
