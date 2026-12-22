import * as L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { LatLng } from '../core/geo.ts';
import type { SunRun } from '../core/sunSide.ts';
import type { Place, TimedRoute } from '../routes/types.ts';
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

export function createMap(container: HTMLElement): MapView {
  const map = L.map(container, { preferCanvas: true, zoomControl: true }).setView(INDIA_CENTRE, 5);
  map.attributionControl.setPrefix(false);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
  }).addTo(map);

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
