import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { distanceM } from '../../core/geo.ts';
import { BOUNDARY_SOURCE, indiaStyle, LOCAL_PLACE_CLASSES } from './style.ts';

type Layer = { id: string; type: string; source?: string; 'source-layer'?: string; filter?: unknown };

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
        expect(layer.filter).toEqual(['match', ['get', 'class'], LOCAL_PLACE_CLASSES, true, false]);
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
