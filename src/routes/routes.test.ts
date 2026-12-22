import { describe, expect, it } from 'vitest';
import { distanceM, pathLengthM } from '../core/geo.ts';
import { istDate } from '../core/time.ts';
import { hitToPlace } from '../places/nominatim.ts';
import { dedupe, toPlace } from '../places/photon.ts';
import { detourRatio, parseBrouter, trimSpurs } from './brouter.ts';
import { lineRoute } from './line.ts';
import { parseOsrm } from './osrm.ts';
import { pack, routeKey, unpack } from './store.ts';
import { estimateDurationMs, timeRoute } from './timing.ts';
import { modeInfo, NoRouteError, type RawRoute } from './types.ts';

const mumbai = { lat: 19.076, lng: 72.8777 };
const pune = { lat: 18.5204, lng: 73.8567 };

const road: RawRoute = {
  coords: [
    { lat: 19.0, lng: 72.8 },
    { lat: 19.0, lng: 72.9 },
    { lat: 19.0, lng: 73.0 },
    { lat: 19.0, lng: 73.1 },
  ],
  // Slow first segment, then two fast ones.
  segSeconds: [600, 200, 200],
  source: 'osrm',
  approximate: false,
  distanceM: 31_500,
};

describe('timeRoute', () => {
  const depart = istDate('2026-12-24', '08:00');

  it('stretches the route to the given arrival, keeping the router pace', () => {
    const route = timeRoute(road, depart, istDate('2026-12-24', '09:00'), modeInfo('cab'));
    const minutes = route.points.map((p) => (p.t - depart.getTime()) / 60_000);
    expect(minutes).toEqual([0, 36, 48, 60]);
    expect(route.arrivalEstimated).toBe(false);
  });

  it('estimates arrival from the router times and the transport when none is given', () => {
    const cab = timeRoute(road, depart, null, modeInfo('cab'));
    const bus = timeRoute(road, depart, null, modeInfo('bus'));
    expect(cab.arrive.getTime() - depart.getTime()).toBe(1000 * 1000);
    expect(bus.arrive.getTime()).toBeGreaterThan(cab.arrive.getTime());
    expect(cab.arrivalEstimated).toBe(true);
  });

  it('paces by distance when the router gives no times', () => {
    const rail: RawRoute = { ...road, segSeconds: undefined, source: 'brouter' };
    const route = timeRoute(rail, depart, istDate('2026-12-24', '09:00'), modeInfo('train'));
    const minutes = route.points.map((p) => Math.round((p.t - depart.getTime()) / 60_000));
    expect(minutes).toEqual([0, 20, 40, 60]);
  });

  it('estimates a train by its typical speed', () => {
    const rail: RawRoute = { ...road, segSeconds: undefined, source: 'brouter', distanceM: 110_000 };
    expect(estimateDurationMs(rail, modeInfo('train'))).toBe(2 * 3_600_000);
  });

  it('keeps times in order across midnight', () => {
    const route = timeRoute(road, istDate('2026-12-24', '23:30'), istDate('2026-12-25', '00:30'), modeInfo('bus'));
    expect(route.points.every((p, i, all) => i === 0 || p.t > all[i - 1].t)).toBe(true);
  });
});

describe('lineRoute', () => {
  it('draws an approximate straight line through the stops', () => {
    const route = lineRoute([mumbai, pune], 'no-route');
    expect(route.approximate).toBe(true);
    expect(route.fallback).toBe('no-route');
    expect(route.coords.length).toBeGreaterThan(20);
    expect(route.coords[0]).toEqual(mumbai);
    expect(distanceM(route.coords[route.coords.length - 1], pune)).toBeLessThan(1);
    expect(pathLengthM(route.coords)).toBeCloseTo(distanceM(mumbai, pune), -2);
  });

  it('passes through a via stop', () => {
    const lonavala = { lat: 18.7546, lng: 73.4062 };
    const route = lineRoute([mumbai, lonavala, pune], 'mode');
    expect(route.coords.some((c) => distanceM(c, lonavala) < 1)).toBe(true);
  });
});

describe('parseOsrm', () => {
  const answer = {
    code: 'Ok',
    routes: [
      {
        distance: 2000,
        duration: 120,
        geometry: { coordinates: [[72.8, 19.0], [72.81, 19.0], [72.82, 19.0]] as Array<[number, number]> },
        legs: [{ annotation: { duration: [50, 70] } }],
      },
    ],
  };

  it('reads coordinates as lat/lng and keeps segment times', () => {
    const route = parseOsrm(answer);
    expect(route.coords[1]).toEqual({ lat: 19.0, lng: 72.81 });
    expect(route.segSeconds).toEqual([50, 70]);
    expect(route.distanceM).toBe(2000);
  });

  it('drops segment times that do not line up with the path', () => {
    const route = parseOsrm({ ...answer, routes: [{ ...answer.routes[0], legs: [{ annotation: { duration: [50] } }] }] });
    expect(route.segSeconds).toBeUndefined();
  });

  it('reports no route', () => {
    expect(() => parseOsrm({ code: 'NoRoute' })).toThrow(NoRouteError);
  });
});

describe('parseBrouter', () => {
  it('reads the track and its length', () => {
    const route = parseBrouter({
      features: [
        {
          properties: { 'track-length': '1234' },
          geometry: { coordinates: [[72.8, 19.0, 5], [72.81, 19.0, 6]] },
        },
      ],
    });
    expect(route.coords).toEqual([{ lat: 19.0, lng: 72.8 }, { lat: 19.0, lng: 72.81 }]);
    expect(route.distanceM).toBe(1234);
  });

  it('reports no track when the answer is empty', () => {
    expect(() => parseBrouter({ features: [] })).toThrow(NoRouteError);
  });

  it('measures how far round a route goes', () => {
    const route: RawRoute = { coords: [mumbai, pune], source: 'brouter', approximate: false, distanceM: 2 * distanceM(mumbai, pune) };
    expect(detourRatio(route, [mumbai, pune])).toBeCloseTo(2);
  });
});

describe('place results', () => {
  const feature = (name: string, lng: number, lat: number, key = 'railway') => ({
    geometry: { coordinates: [lng, lat] as [number, number] },
    properties: { name, osm_key: key, city: 'New Delhi', state: 'Delhi', countrycode: 'IN' },
  });

  it('turns a search hit into a place', () => {
    expect(toPlace(feature('Rajiv Chowk', 77.2193, 28.6327))).toEqual({
      name: 'Rajiv Chowk',
      detail: 'New Delhi, Delhi',
      lat: 28.6327,
      lng: 77.2193,
      station: true,
    });
  });

  it('does not repeat the place name in the detail', () => {
    const hit = { geometry: { coordinates: [73.85, 18.52] as [number, number] }, properties: { name: 'Pune', city: 'Pune', state: 'Maharashtra', countrycode: 'IN' } };
    expect(toPlace(hit)?.detail).toBe('Maharashtra');
  });

  it('names a state only for places the data files under India', () => {
    const hit = {
      geometry: { coordinates: [73.47, 34.37] as [number, number] },
      properties: { name: 'Muzaffarabad', county: 'Muzaffarabad District', state: 'Azad Kashmir', countrycode: 'PK' },
    };
    expect(toPlace(hit)?.detail).toBe('Muzaffarabad District');
  });

  it('reads a backup search hit the same way', () => {
    const hit = { lat: '18.5288773', lon: '73.8744146', name: 'Pune Junction', category: 'railway', address: { city: 'Pune', state: 'Maharashtra' } };
    expect(hitToPlace(hit)).toEqual({ name: 'Pune Junction', detail: 'Pune, Maharashtra', lat: 18.5288773, lng: 73.8744146, station: true });
    expect(hitToPlace({ lat: 'x', lon: '1', name: 'Nowhere' })).toBeNull();
  });

  it('keeps one of two nodes of the same station', () => {
    const places = [feature('Rajiv Chowk', 77.2193, 28.6327), feature('Rajiv Chowk', 77.2197, 28.6328), feature('Rajiv Chowk', 75.8, 26.9)]
      .map(toPlace)
      .filter((p) => p !== null);
    expect(dedupe(places)).toHaveLength(2);
  });
});

describe('trimSpurs', () => {
  // About 111 m per 0.001 degree of latitude.
  const north = (steps: number, lng: number) => Array.from({ length: steps }, (_, i) => ({ lat: 12.97 + i * 0.001, lng }));
  const east = (steps: number) => Array.from({ length: steps }, (_, i) => ({ lat: 12.97, lng: 77.575 + i * 0.001 }));

  it('cuts a run up the wrong line and back', () => {
    const up = north(10, 77.57);
    // The return track runs about 5 m to the side.
    const down = north(10, 77.57005).reverse();
    const route: RawRoute = { coords: [...up, ...down, ...east(20)], source: 'brouter', approximate: false, distanceM: 4200 };
    const trimmed = trimSpurs(route);
    expect(trimmed.coords.length).toBeLessThan(25);
    expect(trimmed.coords[0]).toEqual(up[0]);
    expect(trimmed.coords[trimmed.coords.length - 1]).toEqual(route.coords[route.coords.length - 1]);
    expect(trimmed.coords.every((c) => c.lat < 12.9705)).toBe(true);
    expect(trimmed.distanceM).toBeLessThan(2800);
  });

  it('cuts a spur that has a single point at its far end', () => {
    const start = { lat: 12.97, lng: 77.57 };
    const route: RawRoute = {
      coords: [start, { lat: 12.975, lng: 77.57 }, { lat: 12.97, lng: 77.57005 }, ...east(10)],
      source: 'brouter',
      approximate: false,
      distanceM: 2600,
    };
    expect(trimSpurs(route).coords.some((c) => c.lat > 12.9705)).toBe(false);
  });

  it('leaves an ordinary route alone', () => {
    const route: RawRoute = { coords: [...north(10, 77.57), ...east(20).map((c) => ({ ...c, lat: 12.98 }))], source: 'brouter', approximate: false, distanceM: 3100 };
    expect(trimSpurs(route)).toBe(route);
  });
});

describe('route store', () => {
  it('packs a route and reads it back to within a metre', () => {
    const back = unpack(pack(road))!;
    expect(back.coords).toHaveLength(road.coords.length);
    expect(distanceM(back.coords[2], road.coords[2])).toBeLessThan(1.5);
    expect(back.segSeconds).toEqual(road.segSeconds);
    expect(back.source).toBe('osrm');
    expect(back.distanceM).toBe(road.distanceM);
  });

  it('keeps a track route free of segment times', () => {
    const back = unpack(pack({ ...road, segSeconds: undefined, source: 'brouter' }))!;
    expect(back.segSeconds).toBeUndefined();
  });

  it('ignores what it cannot read', () => {
    expect(unpack('not json')).toBeNull();
    expect(unpack('{"c":[1,2]}')).toBeNull();
  });

  it('keys a trip by its router and stops', () => {
    expect(routeKey('rail', [mumbai, pune])).not.toBe(routeKey('road', [mumbai, pune]));
    expect(routeKey('rail', [mumbai, pune])).not.toBe(routeKey('rail', [pune, mumbai]));
  });
});
