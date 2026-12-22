import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { distanceM } from '../../core/geo.ts';
import {
  BOUNDARY_SOURCE,
  CHINA_OCCUPIED,
  hiddenIn,
  indiaStyle,
  LABEL_TEXT,
  LOCAL_PLACE_CLASSES,
  PAKISTAN_OCCUPIED,
  REJECTED_PLACE_NAMES,
} from './style.ts';

type Layer = { id: string; type: string; source?: string; 'source-layer'?: string; filter?: unknown; layout?: Record<string, unknown> };

const style = indiaStyle('https://example.test/india-boundary.geojson');
const layers = style.layers as Layer[];

describe('base map style', () => {
  it('takes no border line of any kind from the base map data', () => {
    expect(layers.filter((layer) => layer['source-layer'] === 'boundary')).toEqual([]);
  });

  it('draws lines only from the official boundary file, apart from roads, rail, water and the like', () => {
    const official = layers.filter((layer) => layer.source === BOUNDARY_SOURCE);
    expect(official.map((layer) => layer.id)).toEqual(['india-boundary-casing', 'india-boundary']);
    expect(style.sources[BOUNDARY_SOURCE]).toEqual({ type: 'geojson', data: 'https://example.test/india-boundary.geojson' });
  });

  it('shows no state or province names', () => {
    for (const layer of layers.filter((l) => l['source-layer'] === 'place')) {
      const filter = JSON.stringify(layer.filter);
      if (layer.id === 'label_other') {
        expect((layer.filter as unknown[])[1]).toEqual(['match', ['get', 'class'], LOCAL_PLACE_CLASSES, true, false]);
      } else {
        expect(filter).not.toMatch(/"(state|province)"/);
      }
      // Every place label layer names the kinds it shows; none is a catch-all.
      expect(filter).toMatch(/"class"/);
    }
    expect(LOCAL_PLACE_CLASSES).not.toContain('state');
    expect(LOCAL_PLACE_CLASSES).not.toContain('province');
    expect(LOCAL_PLACE_CLASSES).not.toContain('country');
  });

  it('keeps the boundary under the labels', () => {
    const boundaryAt = layers.findIndex((l) => l.id === 'india-boundary');
    const firstLabel = layers.findIndex((l) => l.type === 'symbol');
    expect(boundaryAt).toBeGreaterThan(0);
    expect(boundaryAt).toBeLessThan(firstLabel);
  });
});

describe('words on the map', () => {
  const labelled = layers.filter((layer) => layer.type === 'symbol' && layer.layout?.['text-field'] != null);

  it('shows every name once, in Latin letters, never in the local script', () => {
    expect(labelled.length).toBeGreaterThan(15);
    for (const layer of labelled) expect(layer.layout?.['text-field']).toEqual(LABEL_TEXT);
    expect(JSON.stringify(LABEL_TEXT)).not.toMatch(/nonlatin|"name"|name_en/);
    // Nothing else in the style reads the local-script name either.
    expect(JSON.stringify(layers)).not.toMatch(/name:nonlatin/);
  });

  it('shows no road numbers', () => {
    expect(JSON.stringify(layers.map((layer) => layer.layout ?? {}))).not.toMatch(/"ref"/);
    expect(layers.filter((layer) => /shield/.test(layer.id))).toEqual([]);
  });

  it('keeps every label and every point of interest out of the occupied areas', () => {
    const guarded = layers.filter((layer) => labelled.includes(layer) || layer['source-layer'] === 'poi');
    for (const layer of guarded) {
      const filter = layer.filter as unknown[];
      expect(filter[0]).toBe('all');
      expect(filter[filter.length - 1]).toEqual(['!', ['within', hiddenIn(layer)]]);
    }
  });

  it('does not name the counties China declared over part of Ladakh', () => {
    const places = layers.filter((layer) => layer['source-layer'] === 'place');
    expect(places.length).toBeGreaterThan(5);
    for (const layer of places) {
      expect(layer.filter as unknown[]).toContainEqual(['!', ['in', LABEL_TEXT, ['literal', REJECTED_PLACE_NAMES]]]);
    }
  });

  it('shows settlement names, and nothing else, in the Pakistan-occupied area', () => {
    const hides = (sourceLayer: string, lat: number, lng: number): boolean =>
      hiddenIn({ 'source-layer': sourceLayer }).coordinates.some((polygon) => pointInRing(lng, lat, polygon[0]));
    expect(hides('place', 35.92, 74.31)).toBe(false); // Gilgit keeps its name
    const other = hiddenIn({ id: 'label_other', 'source-layer': 'place' });
    expect(other.coordinates.some((polygon) => pointInRing(74.31, 35.92, polygon[0]))).toBe(true); // but not its neighbourhoods
    for (const other of ['poi', 'transportation_name', 'water_name', 'aerodrome_label']) {
      expect(hides(other, 35.92, 74.31)).toBe(true); // but not its Pakistani road names and offices
      expect(hides(other, 35.33, 79.55)).toBe(true);
      expect(hides(other, 34.08, 74.8)).toBe(false); // Srinagar is untouched
    }
    expect(hides('place', 35.33, 79.55)).toBe(true); // Aksai Chin: nothing at all
    expect(hides('place', 34.15, 77.58)).toBe(false); // Leh
  });
});

function pointInRing(x: number, y: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

describe('occupied areas', () => {
  const within = (area: { coordinates: number[][][][] }, lat: number, lng: number): boolean =>
    area.coordinates.some((polygon) => pointInRing(lng, lat, polygon[0]));

  it('cover Pakistan-occupied Kashmir and Gilgit-Baltistan', () => {
    for (const [lat, lng] of [
      [35.92, 74.31], // Gilgit
      [35.3, 75.63], // Skardu
      [34.37, 73.47], // Muzaffarabad
      [33.15, 73.75], // Mirpur
      [36.32, 74.65], // Hunza
    ]) {
      expect(within(PAKISTAN_OCCUPIED, lat, lng)).toBe(true);
      expect(within(CHINA_OCCUPIED, lat, lng)).toBe(false);
    }
  });

  it('cover Aksai Chin and the Shaksgam valley', () => {
    expect(CHINA_OCCUPIED.coordinates).toHaveLength(2);
    expect(within(CHINA_OCCUPIED, 35.33, 79.55)).toBe(true); // the Aksai Chin plain
    expect(within(CHINA_OCCUPIED, 34.6, 79.3)).toBe(true); // Lingzi Thang
    expect(within(CHINA_OCCUPIED, 36.1, 76.6)).toBe(true); // Shaksgam valley
  });

  it('leave the rest of Jammu and Kashmir and Ladakh, and the neighbours, alone', () => {
    for (const [lat, lng] of [
      [34.08, 74.8], // Srinagar
      [34.15, 77.58], // Leh
      [34.56, 76.13], // Kargil
      [32.73, 74.86], // Jammu
      [34.2, 74.35], // Baramulla
      [33.77, 74.09], // Poonch
      [34.55, 77.55], // Diskit, Nubra
      [33.25, 78.72], // Hanle
      [33.72, 73.06], // Islamabad
      [37.11, 79.92], // Hotan
      [31.63, 74.87], // Amritsar
      [28.61, 77.21], // New Delhi
    ]) {
      expect(within(PAKISTAN_OCCUPIED, lat, lng)).toBe(false);
      expect(within(CHINA_OCCUPIED, lat, lng)).toBe(false);
    }
  });
});

describe('official boundary file', () => {
  const file = JSON.parse(readFileSync(new URL('../../../public/india-boundary.geojson', import.meta.url), 'utf8'));
  const line: Array<[number, number]> = file.features[0].geometry.coordinates;
  const nearest = (lat: number, lng: number): number => Math.min(...line.map(([x, y]) => distanceM({ lat, lng }, { lat: y, lng: x })));
  const north = Math.max(...line.map((p) => p[1]));

  it('is one line from the Rann of Kutch round to the Sundarbans', () => {
    expect(file.features).toHaveLength(1);
    expect(file.features[0].geometry.type).toBe('LineString');
    expect(line.length).toBeGreaterThan(5000);
    expect(line[0][0]).toBeLessThan(69);
    expect(line[line.length - 1][0]).toBeGreaterThan(88.5);
  });

  it('reaches the northern tip of Ladakh, beyond Gilgit and the Karakoram', () => {
    // The Survey of India puts the northernmost point of India near 37 degrees 6 minutes north.
    expect(north).toBeGreaterThan(37);
    expect(north).toBeLessThan(37.2);
  });

  it('has Gilgit, Skardu, Muzaffarabad and Aksai Chin inside, far from the line', () => {
    // Places on the far side of the Line of Control and the Line of Actual Control: if either
    // of those were the boundary drawn, it would pass close to them.
    expect(nearest(35.92, 74.31)).toBeGreaterThan(60_000); // Gilgit
    expect(nearest(35.3, 75.63)).toBeGreaterThan(60_000); // Skardu
    expect(nearest(34.37, 73.47)).toBeLessThan(40_000); // Muzaffarabad sits near the western boundary
    expect(nearest(35.2, 79.3)).toBeGreaterThan(50_000); // middle of Aksai Chin
    expect(nearest(34.15, 77.58)).toBeGreaterThan(100_000); // Leh
    expect(nearest(35.51, 77.82)).toBeLessThan(15_000); // the Karakoram Pass is on the boundary
  });

  it('does not run along the Line of Control or the Line of Actual Control', () => {
    // Near Keran the land between the Line of Control and the boundary is a strip some 20 km wide.
    expect(nearest(34.52, 73.9)).toBeGreaterThan(15_000);
    expect(nearest(34.95, 76.75)).toBeGreaterThan(60_000); // LoC near Turtuk
    expect(nearest(35.0, 77.0)).toBeGreaterThan(50_000); // NJ9842 and the Siachen glacier
    expect(nearest(34.76, 78.2)).toBeGreaterThan(60_000); // LAC in the Galwan valley
    expect(nearest(34.33, 79.03)).toBeGreaterThan(20_000); // LAC at Kongka La; the boundary is at Lanak La
  });

  it('follows the McMahon Line in Arunachal Pradesh and the Wagah border in Punjab', () => {
    expect(nearest(27.75, 91.75)).toBeLessThan(25_000); // north of Tawang
    expect(nearest(31.6, 74.57)).toBeLessThan(5_000); // Wagah
  });
});
