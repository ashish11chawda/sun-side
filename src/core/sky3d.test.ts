import { describe, expect, it } from 'vitest';
import { distanceM } from './geo.ts';
import { dayTone, domePoint, localFrame, metreInWorld, metresPerPixel, nearestIndex, projectLine, projectPoint, worldXY, type Mat4, type Vec3 } from './sky3d.ts';

const MUMBAI = { lat: 19.076, lng: 72.8777 };

/** World point back to latitude and longitude, to check the frame against the distance maths used elsewhere. */
function toLatLng(p: Vec3): { lat: number; lng: number } {
  return {
    lng: p.x * 360 - 180,
    lat: (Math.atan(Math.sinh(Math.PI * (1 - 2 * p.y))) * 180) / Math.PI,
  };
}

describe('world coordinates', () => {
  it('match the map library for a known place', () => {
    // Values read from MapLibre's MercatorCoordinate.fromLngLat for the same point.
    const p = worldXY(MUMBAI);
    expect(p.x).toBeCloseTo(0.7024380555555556, 14);
    expect(p.y).toBeCloseTo(0.44600412154146973, 14);
    expect(metreInWorld(MUMBAI.lat)).toBeCloseTo(2.643264635950679e-8, 20);
  });

  it('put the corners of the map where Web Mercator does', () => {
    expect(worldXY({ lat: 0, lng: 0 })).toEqual({ x: 0.5, y: 0.5 });
    expect(worldXY({ lat: 0, lng: -180 }).x).toBe(0);
    expect(worldXY({ lat: 85.0511287798, lng: 0 }).y).toBeCloseTo(0, 9);
  });

  it('cover fewer metres per pixel the closer you zoom', () => {
    expect(metresPerPixel(0, 0)).toBeCloseTo(78_185, -1);
    expect(metresPerPixel(MUMBAI.lat, 16) / metresPerPixel(MUMBAI.lat, 17)).toBeCloseTo(2, 10);
  });
});

describe('local frame', () => {
  const frame = localFrame(MUMBAI);

  it('moves east, north and up by the metres asked for', () => {
    const east = toLatLng(frame(500, 0, 0));
    const north = toLatLng(frame(0, 500, 0));
    expect(east.lng).toBeGreaterThan(MUMBAI.lng);
    expect(east.lat).toBeCloseTo(MUMBAI.lat, 6);
    expect(north.lat).toBeGreaterThan(MUMBAI.lat);
    expect(north.lng).toBeCloseTo(MUMBAI.lng, 9);
    expect(distanceM(MUMBAI, east)).toBeCloseTo(500, 0);
    expect(distanceM(MUMBAI, north)).toBeCloseTo(500, 0);
    expect(frame(0, 0, 100).z).toBeCloseTo(100 * metreInWorld(MUMBAI.lat), 20);
    expect(frame(0, 0, 0)).toEqual({ ...worldXY(MUMBAI), z: 0 });
  });

  it('places the sky on a dome: horizon on the ground, straight up overhead', () => {
    const r = 400;
    const unit = metreInWorld(MUMBAI.lat);
    const origin = worldXY(MUMBAI);
    const eastHorizon = domePoint(frame, 90, 0, r);
    expect(eastHorizon.z).toBeCloseTo(0, 20);
    expect((eastHorizon.x - origin.x) / unit).toBeCloseTo(r, 6);
    const overhead = domePoint(frame, 123, 90, r);
    expect(overhead.z / unit).toBeCloseTo(r, 6);
    expect((overhead.x - origin.x) / unit).toBeCloseTo(0, 6);
    // South-west, 30 degrees up: half the radius high, and south and west of the place.
    const sw = domePoint(frame, 225, 30, r);
    expect(sw.z / unit).toBeCloseTo(r / 2, 6);
    expect(sw.x).toBeLessThan(origin.x);
    expect(sw.y).toBeGreaterThan(origin.y);
    // Every dome point is one radius from the place.
    const metres = Math.hypot((sw.x - origin.x) / unit, (sw.y - origin.y) / unit, sw.z / unit);
    expect(metres).toBeCloseTo(r, 6);
  });
});

describe('projection', () => {
  // A camera looking down the z axis: w is the depth, so points with z <= 0 are behind it.
  const camera: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0];

  it('puts the middle of the view in the middle of the screen', () => {
    expect(projectPoint(camera, { x: 0, y: 0, z: 2 }, 800, 600)).toEqual({ x: 400, y: 300 });
    // Further right and further up in the view: right and up on screen, where y grows downward.
    const p = projectPoint(camera, { x: 1, y: 1, z: 2 }, 800, 600);
    expect(p).toEqual({ x: 600, y: 150 });
  });

  it('draws nothing for a point behind the camera', () => {
    expect(projectPoint(camera, { x: 0, y: 0, z: -1 }, 800, 600)).toBeNull();
    expect(projectPoint(camera, { x: 0, y: 0, z: 0 }, 800, 600)).toBeNull();
  });

  it('cuts a line where it passes behind the camera', () => {
    const line = [
      { x: 0, y: 0, z: 2 },
      { x: 0, y: 0, z: 1 },
      { x: 1, y: 0, z: -1 },
      { x: 1, y: 0, z: -2 },
      { x: 0, y: 0, z: 1 },
    ];
    const pieces = projectLine(camera, line, 800, 600);
    expect(pieces).toHaveLength(2);
    // The first piece keeps its two visible points and gains the point where it is cut.
    expect(pieces[0]).toHaveLength(3);
    expect(pieces[0][0]).toEqual({ x: 400, y: 300 });
    expect(pieces[1]).toHaveLength(2);
    expect(pieces[1][1]).toEqual({ x: 400, y: 300 });
    for (const p of pieces.flat()) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
  });

  it('keeps a wholly visible line in one piece and drops a wholly hidden one', () => {
    const seen = [1, 2, 3].map((z) => ({ x: 0, y: 0, z }));
    expect(projectLine(camera, seen, 100, 100)).toHaveLength(1);
    const hidden = [-1, -2, -3].map((z) => ({ x: 0, y: 0, z }));
    expect(projectLine(camera, hidden, 100, 100)).toEqual([]);
  });
});

describe('nearest point', () => {
  it('finds the closest point on screen and skips the ones off stage', () => {
    const points = [{ x: 0, y: 0 }, null, { x: 10, y: 10 }, { x: 50, y: 50 }];
    expect(nearestIndex(points, 12, 9)).toEqual({ index: 2, distance: Math.hypot(2, 1) });
    expect(nearestIndex([null, null], 0, 0)).toEqual({ index: -1, distance: Infinity });
  });
});

describe('look of the day', () => {
  it('is dark at night, light by day and orange at the horizon', () => {
    expect(dayTone(-20).night).toBe(1);
    expect(dayTone(-6).night).toBe(1);
    expect(dayTone(40).night).toBe(0);
    expect(dayTone(0).night).toBeCloseTo(0.5, 10);
    expect(dayTone(0).glow).toBe(1);
    expect(dayTone(40).glow).toBe(0);
    expect(dayTone(-30).glow).toBe(0);
    expect(dayTone(60).sky).toBe('rgb(112, 178, 240)');
    expect(dayTone(-30).sky).toBe('rgb(16, 22, 52)');
  });

  it('gets steadily lighter as the sun climbs', () => {
    let last = 2;
    for (let altitude = -10; altitude <= 20; altitude += 1) {
      const { night } = dayTone(altitude);
      expect(night).toBeLessThanOrEqual(last);
      last = night;
    }
  });
});
