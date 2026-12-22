import { describe, expect, it } from 'vitest';
import { buildDayPath, dialXY, shadowOf, sunAt, sunDayPath } from './sunPath.ts';

const delhi = { lat: 28.6139, lng: 77.209 };
const mumbai = { lat: 19.076, lng: 72.8777 };

describe('sunDayPath', () => {
  it('matches Delhi on the June solstice', () => {
    const path = sunDayPath('2026-06-21', delhi.lat, delhi.lng);
    // Published times: sunrise about 5:24 am, sunset about 7:22 pm IST.
    expect(path.rise!.minutes).toBeGreaterThan(5 * 60 + 18);
    expect(path.rise!.minutes).toBeLessThan(5 * 60 + 30);
    expect(path.set!.minutes).toBeGreaterThan(19 * 60 + 16);
    expect(path.set!.minutes).toBeLessThan(19 * 60 + 28);
    // The sun rises north of east and peaks about 85 degrees up.
    expect(path.rise!.azimuth).toBeGreaterThan(58);
    expect(path.rise!.azimuth).toBeLessThan(66);
    expect(path.peak.altitude).toBeGreaterThan(84);
    expect(path.peak.altitude).toBeLessThan(86);
  });

  it('matches Mumbai in late December', () => {
    const path = sunDayPath('2026-12-24', mumbai.lat, mumbai.lng);
    // Published times: sunrise about 7:08 am, sunset about 6:08 pm IST.
    expect(Math.abs(path.rise!.minutes - (7 * 60 + 8))).toBeLessThan(6);
    expect(Math.abs(path.set!.minutes - (18 * 60 + 8))).toBeLessThan(6);
    // A winter sun rises south of east, stays in the southern sky and peaks under 50 degrees.
    expect(path.rise!.azimuth).toBeGreaterThan(110);
    expect(path.peak.azimuth).toBeGreaterThan(170);
    expect(path.peak.azimuth).toBeLessThan(190);
    expect(path.peak.altitude).toBeGreaterThan(45);
    expect(path.peak.altitude).toBeLessThan(50);
  });

  it('draws one arc from sunrise to sunset with an hour mark for each daylight hour', () => {
    const path = sunDayPath('2026-12-24', mumbai.lat, mumbai.lng);
    expect(path.arcs).toHaveLength(1);
    const arc = path.arcs[0];
    expect(arc[0].minutes).toBe(path.rise!.minutes);
    expect(arc[arc.length - 1].minutes).toBe(path.set!.minutes);
    expect(arc.every((s) => s.altitude >= 0)).toBe(true);
    expect(path.hours.map((h) => h.minutes / 60)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
  });

  it('has the sun low in the east soon after sunrise', () => {
    const s = sunAt('2026-12-24', 8 * 60, mumbai.lat, mumbai.lng);
    expect(s.altitude).toBeGreaterThan(5);
    expect(s.altitude).toBeLessThan(15);
    expect(s.azimuth).toBeGreaterThan(110);
    expect(s.azimuth).toBeLessThan(125);
  });
});

describe('buildDayPath', () => {
  it('splits the path in two when the body is up at both ends of the day, as the moon often is', () => {
    // Up until 05:00, down until 17:00, then up again.
    const sky = (date: Date) => {
      const hours = ((date.getTime() / 3_600_000 + 5.5) % 24 + 24) % 24;
      const up = hours < 5 || hours > 17;
      return { azimuth: hours * 15, altitude: up ? 20 : -20 };
    };
    const path = buildDayPath('2026-12-24', 19, 72.8, sky, { rise: 17 * 60, set: 5 * 60 });
    expect(path.arcs).toHaveLength(2);
    expect(path.arcs[0][path.arcs[0].length - 1].minutes).toBe(5 * 60);
    expect(path.arcs[1][0].minutes).toBe(17 * 60);
  });

  it('copes with a day that has no rise or set', () => {
    const path = buildDayPath('2026-12-24', 19, 72.8, () => ({ azimuth: 90, altitude: -10 }), { rise: null, set: null });
    expect(path.arcs).toEqual([]);
    expect(path.hours).toEqual([]);
    expect(path.rise).toBeNull();
  });
});

describe('dialXY', () => {
  it('puts the horizon on the rim, north at the top', () => {
    const north = dialXY(0, 0, 100);
    expect(north.x).toBeCloseTo(0);
    expect(north.y).toBeCloseTo(-100);
    const east = dialXY(90, 0, 100);
    expect(east.x).toBeCloseTo(100);
    expect(east.y).toBeCloseTo(0);
  });

  it('puts higher positions closer to the centre', () => {
    const p = dialXY(180, 45, 100);
    expect(p.x).toBeCloseTo(0);
    expect(p.y).toBeCloseTo(50);
    expect(Math.hypot(dialXY(123, 90, 100).x, dialXY(123, 90, 100).y)).toBeCloseTo(0);
  });
});

describe('shadowOf', () => {
  it('points away from the sun and is as long as the object at 45 degrees', () => {
    const shadow = shadowOf({ minutes: 600, azimuth: 135, altitude: 45 })!;
    expect(shadow.direction).toBe(315);
    expect(shadow.lengthRatio).toBeCloseTo(1);
  });

  it('is absent when the sun is down', () => {
    expect(shadowOf({ minutes: 60, azimuth: 10, altitude: -30 })).toBeNull();
  });
});
