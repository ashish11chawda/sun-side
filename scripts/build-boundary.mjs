// Builds two files for the map.
//
// 1. public/india-boundary.geojson: India's international land boundary as the
//    Survey of India draws it, for the map to show in place of the border
//    lines in the base map's own data.
// 2. src/ui/basemap/occupied-areas.json: the parts of Jammu and Kashmir and
//    Ladakh that lie inside that boundary but are occupied by Pakistan or held
//    by China. The base map's data labels roads, offices and new settlements
//    there the way the occupying country does, so the style hides those labels
//    inside these outlines (see src/ui/basemap/style.ts).
//
// Run by hand when the source changes:  node scripts/build-boundary.mjs [folder with the two downloads]
//
// Sources
// - Outline: DataMeet's india-soi.geojson, dissolved from Survey of India state
//   maps (CC BY-SA 2.5 / ODbL). https://github.com/datameet/maps/tree/master/Country
// - Which part of the outline is land border and which is coast: Natural Earth
//   10m countries, India point-of-view edition (public domain). Only used to
//   tell the two apart; none of its geometry is kept.
// - Where the occupied areas end on the Indian side: Natural Earth 10m
//   countries, default edition (public domain), which draws countries by the
//   ground held. Its line is good to a few kilometres, which is enough for
//   deciding which labels to hide. It is never drawn.
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import polygonClipping from 'polygon-clipping';

const SOI = 'https://raw.githubusercontent.com/datameet/maps/master/Country/india-soi.geojson';
const NE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries_ind.geojson';
const NE_HELD = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries.geojson';
const NEIGHBOURS = ['Pakistan', 'Afghanistan', 'China', 'Nepal', 'Bhutan', 'Bangladesh', 'Myanmar'];

/** A vertex this close to a neighbour's land is on the land border, not the coast. */
const NEAR_KM = 10;
/** Shorter stretches of "coast" inside the border are only the two datasets disagreeing. */
const GAP_KM = 200;
/** Simplification tolerance in degrees: about 130 m, invisible at the zooms the line is shown. */
const TOLERANCE = 0.0012;

/** Overlaps smaller than this are the two datasets disagreeing about the same border by a kilometre or two. */
const MIN_OCCUPIED_KM2 = 2000;
/** About 1 km: finer than the source line is accurate. */
const OCCUPIED_TOLERANCE = 0.01;

const out = path.resolve(import.meta.dirname, '../public/india-boundary.geojson');
const outOccupied = path.resolve(import.meta.dirname, '../src/ui/basemap/occupied-areas.json');
const cache = process.argv[2];

async function load(url, file) {
  if (cache && existsSync(path.join(cache, file))) return JSON.parse(await readFile(path.join(cache, file), 'utf8'));
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

const km = (a, b) => {
  const rad = Math.PI / 180;
  const x = (b[0] - a[0]) * rad * Math.cos(((a[1] + b[1]) / 2) * rad);
  const y = (b[1] - a[1]) * rad;
  return 6371 * Math.hypot(x, y);
};

const polygons = (geometry) => (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates);

// --- the mainland outline ---------------------------------------------------
const soi = await load(SOI, 'datameet-soi.geojson');
let ring = [];
let mainland = null;
for (const feature of soi.features) {
  for (const polygon of polygons(feature.geometry)) {
    if (polygon[0].length > ring.length) {
      ring = polygon[0];
      mainland = polygon;
    }
  }
}
// A ring repeats its first point at the end.
ring = ring.slice(0, -1);
console.log(`mainland outline: ${ring.length} points`);

// --- neighbours' land, as points on a grid ----------------------------------
const ne = await load(NE, 'ne-ind.geojson');
const CELL = 0.2;
const grid = new Map();
const put = (p) => {
  const key = `${Math.floor(p[0] / CELL)},${Math.floor(p[1] / CELL)}`;
  if (!grid.has(key)) grid.set(key, []);
  grid.get(key).push(p);
};
const found = new Set();
for (const feature of ne.features) {
  const name = feature.properties.ADMIN ?? feature.properties.NAME;
  if (!NEIGHBOURS.includes(name)) continue;
  found.add(name);
  for (const polygon of polygons(feature.geometry)) {
    const outer = polygon[0];
    for (let i = 1; i < outer.length; i++) {
      const a = outer[i - 1];
      const b = outer[i];
      if (Math.max(a[0], b[0]) < 60 || Math.min(a[0], b[0]) > 100 || Math.max(a[1], b[1]) < 5 || Math.min(a[1], b[1]) > 40) continue;
      // A point at least every 2 km along each edge.
      const steps = Math.max(1, Math.ceil(km(a, b) / 2));
      for (let s = 0; s <= steps; s++) put([a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps]);
    }
  }
}
const missing = NEIGHBOURS.filter((n) => !found.has(n));
if (missing.length) throw new Error(`Neighbours not found in Natural Earth: ${missing.join(', ')}`);

const nearNeighbour = (p) => {
  const cx = Math.floor(p[0] / CELL);
  const cy = Math.floor(p[1] / CELL);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (const q of grid.get(`${cx + dx},${cy + dy}`) ?? []) if (km(p, q) <= NEAR_KM) return true;
    }
  }
  return false;
};

// --- the land border: the one long stretch of the outline next to neighbours --
const land = ring.map(nearNeighbour);
// Start walking from a point well inside the coast, so the border is not split across the ring's seam.
let start = 0;
{
  let best = 0;
  let run = 0;
  for (let i = 0; i < 2 * ring.length; i++) {
    const k = i % ring.length;
    run = land[k] ? 0 : run + 1;
    if (run > best && run <= ring.length) {
      best = run;
      start = (k - Math.floor(run / 2) + ring.length) % ring.length;
    }
  }
}
const order = ring.map((_, i) => (start + i) % ring.length);
// Close short gaps.
let lastLand = -1;
let gapKm = 0;
for (let n = 0; n < order.length; n++) {
  const k = order[n];
  if (n > 0) gapKm += km(ring[order[n - 1]], ring[k]);
  if (land[k]) {
    if (lastLand >= 0 && n - lastLand > 1 && gapKm <= GAP_KM) for (let m = lastLand + 1; m < n; m++) land[order[m]] = true;
    lastLand = n;
    gapKm = 0;
  }
}
// The longest run.
let bestFrom = 0;
let bestLen = 0;
let from = -1;
for (let n = 0; n <= order.length; n++) {
  const on = n < order.length && land[order[n]];
  if (on && from < 0) from = n;
  if (!on && from >= 0) {
    if (n - from > bestLen) {
      bestLen = n - from;
      bestFrom = from;
    }
    from = -1;
  }
}
const border = order.slice(bestFrom, bestFrom + bestLen).map((k) => ring[k]);

// --- simplify (Douglas-Peucker, without recursion) --------------------------
function simplify(points, tolerance) {
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a];
    const [bx, by] = points[b];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let far = -1;
    let farDist = tolerance * tolerance;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i];
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
      const d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
      if (d > farDist) {
        farDist = d;
        far = i;
      }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

const line = simplify(border, TOLERANCE).map(([x, y]) => [Number(x.toFixed(4)), Number(y.toFixed(4))]);
let lengthKm = 0;
for (let i = 1; i < line.length; i++) lengthKm += km(line[i - 1], line[i]);

const geojson = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: {
        name: 'International boundary of India',
        source: 'Survey of India state maps, dissolved by the DataMeet India community',
        licence: 'CC BY-SA 2.5 India / ODbL',
      },
      geometry: { type: 'LineString', coordinates: line },
    },
  ],
};
const text = JSON.stringify(geojson);
await writeFile(out, text);
const xs = line.map((p) => p[0]);
const ys = line.map((p) => p[1]);
console.log(
  `land border: ${border.length} points -> ${line.length} after simplifying, ${Math.round(lengthKm)} km, ` +
    `${Math.round(text.length / 1024)} kB, from ${line[0]} to ${line[line.length - 1]}, ` +
    `north to ${Math.max(...ys)}, west to ${Math.min(...xs)}, east to ${Math.max(...xs)}`,
);

// --- the occupied areas ------------------------------------------------------
// Whatever lies inside India's outline and inside the ground Natural Earth's
// default edition gives to Pakistan or to China.
const held = await load(NE_HELD, 'ne-default.geojson');
const km2 = (outer) => {
  let twice = 0;
  for (let i = 1; i < outer.length; i++) twice += outer[i - 1][0] * outer[i][1] - outer[i][0] * outer[i - 1][1];
  const midLat = outer.reduce((sum, p) => sum + p[1], 0) / outer.length;
  return (Math.abs(twice) / 2) * 111.2 * 111.2 * Math.cos((midLat * Math.PI) / 180);
};
const occupied = {};
for (const [key, admin] of [
  ['pakistan', 'Pakistan'],
  ['china', 'China'],
]) {
  const country = held.features.find((f) => f.properties.ADMIN === admin);
  if (!country) throw new Error(`${admin} not found in Natural Earth`);
  const pieces = polygonClipping
    .intersection([mainland], polygons(country.geometry))
    .filter((polygon) => km2(polygon[0]) >= MIN_OCCUPIED_KM2)
    // The outer ring only: a label in a hole would be in an occupied area too.
    .map((polygon) => [simplify(polygon[0], OCCUPIED_TOLERANCE).map(([x, y]) => [Number(x.toFixed(3)), Number(y.toFixed(3))])]);
  if (!pieces.length) throw new Error(`No occupied area found for ${admin}`);
  occupied[key] = { type: 'MultiPolygon', coordinates: pieces };
  console.log(
    `occupied, ${key}: ${pieces.length} area(s), ` +
      pieces.map((polygon) => `${Math.round(km2(polygon[0]))} km2 in ${polygon[0].length} points`).join(', '),
  );
}
await writeFile(outOccupied, `${JSON.stringify(occupied)}\n`);
