import { toRad, type LatLng } from './geo.ts';

// Geometry for the 3D sun path: a dome of sky standing on the map at a place.
// The map library works in "world" units, the whole Web Mercator map being
// 1 x 1 with y growing south, and hands out one matrix that turns a world
// point into a point on screen. Everything here is plain arithmetic on that.

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

/** A 4x4 matrix in column order, as WebGL and the map library store them. */
export type Mat4 = ArrayLike<number>;

/** The earth radius the map library uses for its metre scale. */
const EARTH_RADIUS_M = 6_371_008.8;
const EARTH_CIRCUMFERENCE_M = 2 * Math.PI * EARTH_RADIUS_M;

/** Where a place sits in world units. */
export function worldXY(place: LatLng): { x: number; y: number } {
  return {
    x: (place.lng + 180) / 360,
    y: (1 - Math.log(Math.tan(Math.PI / 4 + toRad(place.lat) / 2)) / Math.PI) / 2,
  };
}

/** One metre on the ground at this latitude, in world units. */
export const metreInWorld = (lat: number): number => 1 / (EARTH_CIRCUMFERENCE_M * Math.cos(toRad(lat)));

/** Metres on the ground that one screen pixel covers, looking straight down at this zoom. */
export const metresPerPixel = (lat: number, zoom: number): number =>
  (EARTH_CIRCUMFERENCE_M * Math.cos(toRad(lat))) / (512 * 2 ** zoom);

/** Turns metres east, north and up of a place into a world point. */
export type LocalFrame = (east: number, north: number, up: number) => Vec3;

export function localFrame(place: LatLng): LocalFrame {
  const origin = worldXY(place);
  const unit = metreInWorld(place.lat);
  return (east, north, up) => ({ x: origin.x + east * unit, y: origin.y - north * unit, z: up * unit });
}

/** A point on a dome of the given radius, by compass direction and height above the horizon. */
export function domePoint(frame: LocalFrame, azimuth: number, altitude: number, radius: number): Vec3 {
  const flat = radius * Math.cos(toRad(altitude));
  return frame(flat * Math.sin(toRad(azimuth)), flat * Math.cos(toRad(azimuth)), radius * Math.sin(toRad(altitude)));
}

interface Clip {
  x: number;
  y: number;
  w: number;
}

const toClip = (m: Mat4, p: Vec3): Clip => ({
  x: m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12],
  y: m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13],
  w: m[3] * p.x + m[7] * p.y + m[11] * p.z + m[15],
});

const toScreen = (c: Clip, width: number, height: number): ScreenPoint => ({
  x: ((c.x / c.w + 1) / 2) * width,
  y: ((1 - c.y / c.w) / 2) * height,
});

/**
 * How close to the camera a point may be and still be drawn. `w` is the distance in front of the
 * camera, in the matrix's own units; at or behind zero the point has no place on screen.
 */
const NEAR = 1e-6;

/** Where a world point lands on screen, or null when it is behind the camera. */
export function projectPoint(m: Mat4, p: Vec3, width: number, height: number): ScreenPoint | null {
  const c = toClip(m, p);
  return c.w > NEAR ? toScreen(c, width, height) : null;
}

/**
 * A line through world points, as the pieces of it that are in front of the camera. A piece that
 * crosses behind the camera is cut where it crosses, so nothing is drawn through the viewer.
 */
export function projectLine(m: Mat4, points: Vec3[], width: number, height: number): ScreenPoint[][] {
  const pieces: ScreenPoint[][] = [];
  let piece: ScreenPoint[] | null = null;
  let before: Clip | null = null;
  const cut = (a: Clip, b: Clip): Clip => {
    const t = (NEAR - a.w) / (b.w - a.w);
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, w: NEAR };
  };
  for (const point of points) {
    const c = toClip(m, point);
    const visible = c.w > NEAR;
    if (visible) {
      if (!piece) {
        piece = [];
        pieces.push(piece);
        if (before) piece.push(toScreen(cut(before, c), width, height));
      }
      piece.push(toScreen(c, width, height));
    } else if (piece && before) {
      piece.push(toScreen(cut(before, c), width, height));
      piece = null;
    }
    before = c;
  }
  return pieces.filter((p) => p.length > 1);
}

/** The point of a list nearest to a spot on screen, skipping those that are off stage. */
export function nearestIndex(points: Array<ScreenPoint | null>, x: number, y: number): { index: number; distance: number } {
  let index = -1;
  let distance = Infinity;
  points.forEach((p, i) => {
    if (!p) return;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < distance) {
      distance = d;
      index = i;
    }
  });
  return { index, distance };
}

type Rgb = [number, number, number];

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t)) as Rgb;
const css = (c: Rgb): string => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
const clamp01 = (t: number): number => Math.max(0, Math.min(1, t));

const NIGHT_SKY: Rgb = [16, 22, 52];
const NIGHT_HORIZON: Rgb = [38, 44, 84];
const DUSK_HORIZON: Rgb = [255, 158, 92];
const DAY_SKY: Rgb = [112, 178, 240];
const DAY_HORIZON: Rgb = [214, 234, 250];

export interface DayTone {
  /** Sky colour overhead and at the horizon. */
  sky: string;
  horizon: string;
  /** How dark the ground is: 0 in full day, 1 in full night. */
  night: number;
  /** How much of the low sun's orange is in the light: 0 to 1, strongest at the horizon. */
  glow: number;
}

/**
 * The look of the day at a given height of the sun: blue at midday, orange near the horizon,
 * dark once the sun is well below it. Civil twilight ends at 6 degrees below.
 */
export function dayTone(altitude: number): DayTone {
  // 0 at 6 degrees below the horizon, 1 at 6 above.
  const day = clamp01((altitude + 6) / 12);
  // Peaks on the horizon, gone by 12 degrees either side.
  const glow = clamp01(1 - Math.abs(altitude) / 12);
  const sky = mix(NIGHT_SKY, DAY_SKY, day);
  const horizon = mix(mix(NIGHT_HORIZON, DAY_HORIZON, day), DUSK_HORIZON, glow * 0.85);
  return { sky: css(sky), horizon: css(horizon), night: 1 - day, glow };
}
