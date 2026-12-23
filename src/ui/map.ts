import * as L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { maplibreGL } from '@maplibre/maplibre-gl-leaflet';
import { setWorkerUrl } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import type { LatLng } from '../core/geo.ts';
import type { SunRun } from '../core/sunSide.ts';
import type { Place, TimedRoute } from '../routes/types.ts';
import { indiaStyle } from './basemap/style.ts';
import { esc, type Tab } from './dom.ts';

/** Route and timeline colours: which side the sun is on. */
export const SIDE_COLOURS: Record<SunRun['side'], string> = {
  left: '#6741d9',
  right: '#f08c00',
  none: '#868e96',
};

export interface MapView {
  /** Draws a trip, coloured by the side the sun is on, and zooms to it. */
  showTrip(route: TimedRoute, runs: SunRun[], stops: Place[]): void;
  clearTrip(): void;
  /** Puts the sun dial at a point. `html` is the dial's SVG. */
  showDial(point: LatLng, html: string, size: number): void;
  /** The dial's element, for updating the moving parts without redrawing it. */
  dialElement(): HTMLElement | null;
  clearDial(): void;
  /** Centres on a point, zooming in if the map is far out. */
  focus(point: LatLng, minZoom: number): void;
  /** Zooms in on a point only if the map is further out than `minZoom`; otherwise leaves the view alone. */
  ensureZoom(point: LatLng, minZoom: number): void;
  /** Shows only the layers that belong to a tab. */
  setTab(tab: Tab): void;
  onTap(handler: (point: LatLng) => void): void;
  /** Call after the map's box changes size. */
  resized(): void;
}

const INDIA_CENTRE: L.LatLngTuple = [22.5, 79.5];

function pin(point: LatLng, letter: string, title: string): L.Marker {
  return L.marker([point.lat, point.lng], {
    icon: L.divIcon({
      className: 'pin-icon',
      html: `<span class="pin" title="${esc(title)}">${esc(letter)}</span>`,
      iconSize: [26, 26],
      iconAnchor: [13, 13],
    }),
    keyboard: false,
    interactive: false,
  });
}

const BOUNDARY_CREDIT =
  'India boundary: Survey of India, via <a href="https://github.com/datameet/maps/tree/master/Country" target="_blank" rel="noopener">DataMeet</a>';

/** The base map is drawn with WebGL2, which a few browsers lack or have switched off. */
function canDrawBaseMap(): boolean {
  try {
    return document.createElement('canvas').getContext('webgl2') !== null;
  } catch {
    return false;
  }
}

/**
 * Adds the base map. False where the browser cannot draw it; the rest of the app must still work then.
 */
function addBaseMap(map: L.Map, boundaryUrl: string): boolean {
  if (!canDrawBaseMap()) return false;
  // MapLibre draws tiles in a worker and finds it next to its own file, which a bundler moves.
  setWorkerUrl(new URL(workerUrl, location.href).href);
  // The base map carries no borders of its own; India's boundary is drawn from the
  // Survey of India's line. See basemap/style.ts for why.
  const base = maplibreGL({ style: indiaStyle(boundaryUrl), attributionControl: false });
  try {
    base.addTo(map);
    return true;
  } catch {
    try {
      map.removeLayer(base);
    } catch {
      // Half-added layers can fail to leave cleanly; there is nothing more to undo.
    }
    return false;
  }
}

/**
 * The stand-in where the base map cannot be drawn: India's official outline on plain ground, with a
 * line saying why. It must never be a ready-drawn tile map from elsewhere, because those draw the
 * border differently (see basemap/style.ts).
 */
function addPlainMap(map: L.Map, boundaryUrl: string): void {
  const pane = map.createPane('outline');
  pane.style.zIndex = '250';
  pane.style.pointerEvents = 'none';
  void fetch(boundaryUrl)
    .then((response) => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
    .then((outline) => {
      L.geoJSON(outline, {
        pane: 'outline',
        interactive: false,
        style: { color: '#5b3f7a', weight: 1.4, fill: false },
      }).addTo(map);
    })
    .catch(() => undefined);
  const Note = L.Control.extend({
    onAdd(): HTMLElement {
      const note = L.DomUtil.create('p', 'map-note');
      note.textContent = 'This browser cannot draw the street map, so only India’s outline is shown. Everything else works.';
      return note;
    },
  });
  new Note({ position: 'bottomleft' }).addTo(map);
}

export function createMap(container: HTMLElement): MapView {
  const map = L.map(container, { preferCanvas: true, zoomControl: true, minZoom: 3, maxZoom: 19 }).setView(INDIA_CENTRE, 5);
  map.attributionControl.setPrefix(false);
  const boundaryUrl = new URL('india-boundary.geojson', document.baseURI).href;
  if (addBaseMap(map, boundaryUrl)) {
    map.attributionControl.addAttribution(
      '<a href="https://openfreemap.org" target="_blank" rel="noopener">OpenFreeMap</a> © ' +
        '<a href="https://www.openmaptiles.org/" target="_blank" rel="noopener">OpenMapTiles</a>, data © ' +
        '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors · ' +
        BOUNDARY_CREDIT,
    );
  } else {
    addPlainMap(map, boundaryUrl);
    map.attributionControl.addAttribution(BOUNDARY_CREDIT);
  }

  // A handle for checking the map by hand or from a test browser; not present in the built site.
  if (import.meta.env.DEV) (window as unknown as { sunSideMap?: L.Map }).sunSideMap = map;

  const tripLayer = L.layerGroup().addTo(map);
  const sunLayer = L.layerGroup();
  let tab: Tab = 'trip';
  let tripBounds: L.LatLngBounds | null = null;
  let dial: L.Marker | null = null;
  let tapHandler: ((point: LatLng) => void) | null = null;

  map.on('click', (event: L.LeafletMouseEvent) => {
    if (tab === 'sun') tapHandler?.({ lat: event.latlng.lat, lng: event.latlng.lng });
  });

  const fitTrip = (): void => {
    if (tripBounds) map.fitBounds(tripBounds, { padding: [28, 28], maxZoom: 15 });
  };

  return {
    showTrip(route, runs, stops) {
      tripLayer.clearLayers();
      const latlngs = route.points.map((p): L.LatLngTuple => [p.lat, p.lng]);
      // A white casing keeps the coloured line readable over any map background.
      L.polyline(latlngs, { color: '#ffffff', weight: 9, opacity: 0.9, interactive: false }).addTo(tripLayer);
      for (const run of runs) {
        L.polyline(latlngs.slice(run.from, run.to + 1), {
          color: SIDE_COLOURS[run.side],
          weight: 5,
          opacity: 1,
          dashArray: route.approximate ? '2 9' : undefined,
          lineCap: 'round',
          interactive: false,
        }).addTo(tripLayer);
      }
      stops.forEach((stop, i) => {
        const letter = i === 0 ? 'A' : i === stops.length - 1 ? 'B' : '·';
        pin(stop, letter, stop.name).addTo(tripLayer);
      });
      tripBounds = L.latLngBounds(latlngs);
      if (tab === 'trip') fitTrip();
    },

    clearTrip() {
      tripLayer.clearLayers();
      tripBounds = null;
    },

    showDial(point, html, size) {
      const icon = L.divIcon({ className: 'dial-icon', html, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
      if (dial) {
        dial.setLatLng([point.lat, point.lng]).setIcon(icon);
      } else {
        dial = L.marker([point.lat, point.lng], { icon, interactive: false, keyboard: false }).addTo(sunLayer);
      }
    },

    dialElement: () => dial?.getElement() ?? null,

    clearDial() {
      sunLayer.clearLayers();
      dial = null;
    },

    focus(point, minZoom) {
      map.setView([point.lat, point.lng], Math.max(map.getZoom(), minZoom));
    },

    ensureZoom(point, minZoom) {
      if (map.getZoom() < minZoom) map.setView([point.lat, point.lng], minZoom);
    },

    setTab(next) {
      tab = next;
      if (next === 'trip') {
        map.removeLayer(sunLayer);
        map.addLayer(tripLayer);
        fitTrip();
      } else {
        map.removeLayer(tripLayer);
        map.addLayer(sunLayer);
        if (dial) map.setView(dial.getLatLng(), Math.max(map.getZoom(), 13));
      }
      container.classList.toggle('map--tappable', next === 'sun');
    },

    onTap(handler) {
      tapHandler = handler;
    },

    resized() {
      map.invalidateSize();
    },
  };
}
