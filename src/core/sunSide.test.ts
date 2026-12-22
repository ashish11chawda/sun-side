import { describe, expect, it } from 'vitest';
import { analyseSunSide, type SkyFn, type TimedPoint } from './sunSide.ts';
import { istDate } from './time.ts';

/** A straight trip: `legs` are [bearing in degrees, minutes] pairs, starting near Nagpur. */
function trip(start: Date, legs: Array<[number, number]>): TimedPoint[] {
  const points: TimedPoint[] = [{ lat: 21.15, lng: 79.09, t: start.getTime() }];
  for (const [bearing, minutes] of legs) {
    // 10 hops per leg, each about 5 km.
    for (let i = 0; i < 10; i++) {
      const prev = points[points.length - 1];
      const rad = (bearing * Math.PI) / 180;
      points.push({
        lat: prev.lat + 0.045 * Math.cos(rad),
        lng: prev.lng + (0.045 * Math.sin(rad)) / Math.cos((prev.lat * Math.PI) / 180),
        t: prev.t + (minutes / 10) * 60_000,
      });
    }
  }
  return points;
}

const fixedSky = (azimuth: number, altitude: number): SkyFn => () => ({ azimuth, altitude });

describe('analyseSunSide with the real sun', () => {
  const eightAm = istDate('2026-12-24', '08:00');

  it('heading due north at 8am puts the sun on the right, so sit on the left', () => {
    const r = analyseSunSide(trip(eightAm, [[0, 60]]));
    expect(r.sunnySide).toBe('right');
    expect(r.recommendation).toBe('left');
    expect(r.shadePct).toBeGreaterThan(95);
  });

  it('heading due south at 8am puts the sun on the left, so sit on the right', () => {
    const r = analyseSunSide(trip(eightAm, [[180, 60]]));
    expect(r.sunnySide).toBe('left');
    expect(r.recommendation).toBe('right');
  });

  it('at night neither side matters', () => {
    const r = analyseSunSide(trip(istDate('2026-12-24', '22:00'), [[0, 60]]));
    expect(r.recommendation).toBe('either');
    expect(r.reason).toBe('night');
    expect(r.shadePct).toBeNull();
    expect(r.daylightMs).toBe(0);
  });

  it('heading east at midday in December has the sun on the right (it is in the south)', () => {
    const r = analyseSunSide(trip(istDate('2026-12-24', '12:00'), [[90, 60]]));
    expect(r.sunnySide).toBe('right');
  });

  it('heading west in the evening, straight at the sun, still picks the southern side in winter', () => {
    const r = analyseSunSide(trip(istDate('2026-12-24', '16:30'), [[270, 45]]));
    expect(r.sunnySide).toBe('left');
  });

  it('counts only the daylight part of a trip that starts before sunrise', () => {
    const r = analyseSunSide(trip(istDate('2026-12-24', '05:00'), [[0, 240]]));
    expect(r.recommendation).toBe('left');
    expect(r.daylightMs).toBeGreaterThan(0);
    expect(r.daylightMs).toBeLessThan(r.tripMs);
    expect(r.runs[0].side).toBe('none');
  });
});

describe('analyseSunSide with a fixed sun', () => {
  const start = istDate('2026-12-24', '09:00');
  const lowEastSun = fixedSky(90, 1);

  it('gives the shade share of the other side', () => {
    // North for 80 minutes (sun on the right), then south for 20 (sun on the left).
    const r = analyseSunSide(trip(start, [[0, 80], [180, 20]]), lowEastSun);
    expect(r.recommendation).toBe('left');
    expect(r.shadePct).toBe(80);
    expect(r.runs.map((run) => run.side)).toEqual(['right', 'left']);
  });

  it('says either side when the two sides are nearly equal', () => {
    const r = analyseSunSide(trip(start, [[0, 52], [180, 48]]), lowEastSun);
    expect(r.recommendation).toBe('either');
    expect(r.reason).toBe('balanced');
  });

  it('says either side when the sun is straight ahead the whole way', () => {
    const r = analyseSunSide(trip(start, [[90, 60]]), lowEastSun);
    expect(r.recommendation).toBe('either');
    expect(r.reason).toBe('little-side-sun');
  });

  it('says either side when the sun is almost overhead', () => {
    const r = analyseSunSide(trip(start, [[0, 60]]), fixedSky(90, 89.5));
    expect(r.recommendation).toBe('either');
    expect(r.reason).toBe('little-side-sun');
  });

  it('weights a low sun more than a high one', () => {
    const low = analyseSunSide(trip(start, [[0, 60]]), fixedSky(90, 10));
    const high = analyseSunSide(trip(start, [[0, 60]]), fixedSky(90, 70));
    expect(low.rightWeight).toBeGreaterThan(high.rightWeight * 2);
  });

  it('ignores a sun below the horizon', () => {
    const r = analyseSunSide(trip(start, [[0, 60]]), fixedSky(90, -3));
    expect(r.rightWeight).toBe(0);
    expect(r.reason).toBe('night');
  });

  it('handles an empty or single-point route', () => {
    expect(analyseSunSide([]).recommendation).toBe('either');
    expect(analyseSunSide([{ lat: 19, lng: 72.8, t: start.getTime() }]).recommendation).toBe('either');
  });

  it('skips points that repeat the same place or time', () => {
    const points = trip(start, [[0, 60]]);
    points.splice(3, 0, { ...points[2] });
    const r = analyseSunSide(points, lowEastSun);
    expect(r.recommendation).toBe('left');
    expect(r.shadePct).toBe(100);
  });
});
