import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import liberty from './liberty.json';
import occupied from './occupied-areas.json';

// The base map is OpenFreeMap's "Liberty" style over OpenStreetMap data. That
// data draws borders where control lies on the ground, which is not India's
// boundary as the Survey of India draws it. So nothing about borders is taken
// from it: every boundary line and every state or province label in the base
// map is removed, and the only international boundary drawn is the official
// one in public/india-boundary.geojson (see scripts/build-boundary.mjs).
//
// The words on the map get the same care, because a border can be read off them
// as easily as off a line:
// - Every name is shown once, in Latin letters. The base style adds the local
//   script underneath, which is Urdu in Pakistan-occupied Kashmir and Chinese in
//   Aksai Chin: that alone marks out the Line of Control.
// - No road-number shields. "N-35" and "G219" are Pakistan's and China's road
//   numbers, drawn on roads inside India's boundary.
// - Inside the Pakistan-occupied area only the names of cities, towns and
//   villages are shown (Gilgit, Skardu, Muzaffarabad: the names India uses too). Road names, offices, banks
//   and other points of interest there carry the occupier's naming.
// - Inside Aksai Chin and the Shaksgam valley nothing is labelled: the names
//   in the data there are China's, for its own roads, posts and new settlements.
//   The two counties China declared over part of Ladakh are not named either.
//
// The style is a pinned copy (liberty.json), not fetched at run time, so a
// change upstream cannot bring any of this back. basemap.test.ts holds it.

/** Label kinds that are safe to keep from the catch-all label layer: parts of towns, hamlets and islands. */
export const LOCAL_PLACE_CLASSES = ['suburb', 'quarter', 'neighbourhood', 'hamlet', 'isolated_dwelling', 'island', 'islet'];

export const BOUNDARY_SOURCE = 'india-boundary';

/** Past this zoom the official line, traced from state maps, is too coarse to sit well on streets, so it fades out. */
const BOUNDARY_FADE: [number, number] = [10.5, 12];

type AnyLayer = LayerSpecification & { 'source-layer'?: string; filter?: unknown; layout?: Record<string, unknown> };
type Area = { type: 'MultiPolygon'; coordinates: number[][][][] };

/** The one name shown for anything: Latin letters, never the local script. */
export const LABEL_TEXT = ['coalesce', ['get', 'name:latin'], ['get', 'name:en']];

/** Inside India's boundary, occupied by Pakistan. */
export const PAKISTAN_OCCUPIED = occupied.pakistan as Area;
/** Inside India's boundary, held by China: Aksai Chin and the Shaksgam valley. */
export const CHINA_OCCUPIED = occupied.china as Area;
const ALL_OCCUPIED: Area = {
  type: 'MultiPolygon',
  coordinates: [...PAKISTAN_OCCUPIED.coordinates, ...CHINA_OCCUPIED.coordinates],
};

/**
 * Where a layer's labels must not appear. The names of cities, towns and villages stay in the
 * Pakistan-occupied area; nothing else does, and that includes the catch-all layer for parts of
 * towns, where the data also holds things that are not places at all.
 */
export function hiddenIn(layer: { id?: string; 'source-layer'?: string }): Area {
  return layer['source-layer'] === 'place' && layer.id !== 'label_other' ? CHINA_OCCUPIED : ALL_OCCUPIED;
}

/**
 * The two counties China declared in December 2024 over land that is partly in Ladakh, which India
 * protested. Their name labels sit a few kilometres outside the boundary, so the outline above does
 * not catch them.
 */
export const REJECTED_PLACE_NAMES = ["He'an", 'Hekang'];

const hasText = (layer: AnyLayer): boolean => layer.type === 'symbol' && layer.layout?.['text-field'] != null;

function keepLayer(layer: AnyLayer): boolean {
  // No border of any level comes from the base map's data.
  if (layer['source-layer'] === 'boundary') return false;
  // State and province names include ones India does not recognise.
  if (layer['source-layer'] === 'place' && /"(state|province)"/.test(JSON.stringify(layer.filter ?? '')) && layer.id !== 'label_other') {
    return false;
  }
  // Road numbers: any label made from a "ref".
  if (hasText(layer) && /"ref"/.test(JSON.stringify(layer.layout?.['text-field']))) return false;
  return true;
}

function tighten(layer: AnyLayer): AnyLayer {
  let next = layer;
  // The catch-all label layer shows "every kind not listed"; turn it into a list of what is allowed.
  if (next.id === 'label_other') {
    next = { ...next, filter: ['match', ['get', 'class'], LOCAL_PLACE_CLASSES, true, false] } as AnyLayer;
  }
  if (!hasText(next) && next['source-layer'] !== 'poi') return next;
  // Points of interest are hidden with their icons, labelled or not.
  const outside = ['!', ['within', hiddenIn(next)]];
  const allowed =
    next['source-layer'] === 'place'
      ? [['!', ['in', LABEL_TEXT, ['literal', REJECTED_PLACE_NAMES]]], outside]
      : [outside];
  next = { ...next, filter: ['all', ...(next.filter ? [next.filter] : []), ...allowed] } as AnyLayer;
  if (hasText(next)) next = { ...next, layout: { ...next.layout, 'text-field': LABEL_TEXT } } as AnyLayer;
  return next;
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
