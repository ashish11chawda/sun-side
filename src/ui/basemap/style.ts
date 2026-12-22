import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import liberty from './liberty.json';

// The base map is OpenFreeMap's "Liberty" style over OpenStreetMap data. That
// data draws borders where control lies on the ground, which is not India's
// boundary as the Survey of India draws it. So nothing about borders is taken
// from it: every boundary line and every state or province label in the base
// map is removed, and the only international boundary drawn is the official
// one in public/india-boundary.geojson (see scripts/build-boundary.mjs).
//
// The style is a pinned copy (liberty.json), not fetched at run time, so a
// change upstream cannot bring a border line back. basemap.test.ts holds this.

/** Label kinds that are safe to keep from the catch-all label layer: parts of towns, hamlets and islands. */
export const LOCAL_PLACE_CLASSES = ['suburb', 'quarter', 'neighbourhood', 'hamlet', 'isolated_dwelling', 'island', 'islet'];

export const BOUNDARY_SOURCE = 'india-boundary';

/** Past this zoom the official line, traced from state maps, is too coarse to sit well on streets, so it fades out. */
const BOUNDARY_FADE: [number, number] = [10.5, 12];

type AnyLayer = LayerSpecification & { 'source-layer'?: string; filter?: unknown };

function keepLayer(layer: AnyLayer): boolean {
  // No border of any level comes from the base map's data.
  if (layer['source-layer'] === 'boundary') return false;
  // State and province names include ones India does not recognise.
  if (layer['source-layer'] === 'place' && /"(state|province)"/.test(JSON.stringify(layer.filter ?? '')) && layer.id !== 'label_other') {
    return false;
  }
  return true;
}

function tighten(layer: AnyLayer): AnyLayer {
  // The catch-all label layer shows "every kind not listed"; turn it into a list of what is allowed.
  if (layer.id === 'label_other') {
    return { ...layer, filter: ['match', ['get', 'class'], LOCAL_PLACE_CLASSES, true, false] } as AnyLayer;
  }
  return layer;
}

/** The map style: Liberty without its borders, plus India's official boundary from `boundaryUrl`. */
export function indiaStyle(boundaryUrl: string): StyleSpecification {
  const base = liberty as unknown as StyleSpecification;
  const layers = (base.layers as AnyLayer[]).filter(keepLayer).map(tighten);

  const opacity = ['interpolate', ['linear'], ['zoom'], BOUNDARY_FADE[0], 1, BOUNDARY_FADE[1], 0];
  const boundary = [
    {
      id: 'india-boundary-casing',
      type: 'line',
      source: BOUNDARY_SOURCE,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': '#ffffff',
        'line-width': ['interpolate', ['linear'], ['zoom'], 3, 2.5, 8, 5],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], BOUNDARY_FADE[0], 0.75, BOUNDARY_FADE[1], 0],
      },
    },
    {
      id: 'india-boundary',
      type: 'line',
      source: BOUNDARY_SOURCE,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': '#5b3f7a',
        'line-width': ['interpolate', ['linear'], ['zoom'], 3, 1, 8, 2.2],
        'line-opacity': opacity,
      },
    },
  ] as unknown as LayerSpecification[];

  // Under the labels, over everything else.
  const firstLabel = layers.findIndex((layer) => layer.type === 'symbol');
  const at = firstLabel < 0 ? layers.length : firstLabel;

  return {
    ...base,
    sources: { ...base.sources, [BOUNDARY_SOURCE]: { type: 'geojson', data: boundaryUrl } },
    layers: [...layers.slice(0, at), ...boundary, ...layers.slice(at)] as LayerSpecification[],
  };
}
