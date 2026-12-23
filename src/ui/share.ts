import { isMode, type Mode, type Place } from '../routes/types.ts';
import { toast, type Tab } from './dom.ts';

export interface TripState {
  mode: Mode;
  from: Place | null;
  to: Place | null;
  via: Place | null;
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM */
  dep: string;
  /** HH:MM, or empty when not given */
  arr: string;
  /** Days after the departure date that the trip arrives. */
  arrDay: number;
}

/** The sun's path as a 3D scene over the place, as the sky seen standing at it, or as a flat dial on the map. */
export type SunView = '3d' | 'eye' | 'map';

export interface SunState {
  at: Place | null;
  view: SunView;
  /** YYYY-MM-DD */
  date: string;
  /** Minutes since midnight IST. */
  minutes: number;
}

export interface UrlState {
  tab: Tab;
  trip: Partial<TripState>;
  sun: Partial<SunState>;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** "18.52888,73.87441,Pune Junction" */
const placeToParam = (place: Place): string => `${place.lat.toFixed(5)},${place.lng.toFixed(5)},${place.name}`;

function placeFromParam(param: string | null): Place | null {
  if (!param) return null;
  const [lat, lng, ...name] = param.split(',');
  const place = { lat: Number(lat), lng: Number(lng), name: name.join(',').slice(0, 120) || 'Dropped pin' };
  const valid = lat !== '' && lng !== '' && Math.abs(place.lat) <= 90 && Math.abs(place.lng) <= 180;
  return valid ? place : null;
}

/** Reads a shared link. Anything missing or malformed is simply left out. */
export function readUrl(search: string): UrlState {
  const q = new URLSearchParams(search);
  const trip: Partial<TripState> = {};
  const sun: Partial<SunState> = {};

  const mode = q.get('mode');
  if (isMode(mode)) trip.mode = mode;
  trip.from = placeFromParam(q.get('from'));
  trip.to = placeFromParam(q.get('to'));
  trip.via = placeFromParam(q.get('via'));
  const tab: Tab = q.get('tab') === 'sun' ? 'sun' : 'trip';

  const date = q.get('date');
  if (date && DATE.test(date) && !Number.isNaN(Date.parse(date))) {
    trip.date = date;
    sun.date = date;
  }
  const dep = q.get('dep');
  if (dep && TIME.test(dep)) trip.dep = dep;
  const arr = q.get('arr');
  if (arr && TIME.test(arr)) trip.arr = arr;
  const arrDay = Number(q.get('arrday'));
  if (arrDay === 1 || arrDay === 2) trip.arrDay = arrDay;

  sun.at = placeFromParam(q.get('at'));
  const view = q.get('view');
  if (view === 'map' || view === 'eye') sun.view = view;
  const time = q.get('time');
  if (time && TIME.test(time)) {
    const [h, m] = time.split(':').map(Number);
    sun.minutes = h * 60 + m;
  }
  return { tab, trip, sun };
}

export function tripQuery(state: TripState): string {
  const q = new URLSearchParams();
  q.set('mode', state.mode);
  if (state.from) q.set('from', placeToParam(state.from));
  if (state.to) q.set('to', placeToParam(state.to));
  if (state.via) q.set('via', placeToParam(state.via));
  q.set('date', state.date);
  q.set('dep', state.dep);
  if (state.arr) {
    q.set('arr', state.arr);
    if (state.arrDay > 0) q.set('arrday', String(state.arrDay));
  }
  return q.toString();
}

export function sunQuery(state: SunState): string {
  const q = new URLSearchParams();
  q.set('tab', 'sun');
  if (state.at) q.set('at', placeToParam(state.at));
  q.set('date', state.date);
  const minutes = Math.max(0, Math.min(1439, Math.round(state.minutes)));
  const h = String(Math.floor(minutes / 60)).padStart(2, '0');
  const m = String(minutes % 60).padStart(2, '0');
  q.set('time', `${h}:${m}`);
  // 3D is what a link opens in unless it says otherwise.
  if (state.view !== '3d') q.set('view', state.view);
  return q.toString();
}

/** Keeps the address bar in step with what is on screen, so copying it shares the view. */
export function setQuery(query: string): void {
  const url = `${location.pathname}${query ? `?${query}` : ''}`;
  if (url !== `${location.pathname}${location.search}`) history.replaceState(null, '', url);
}

/** Opens the phone's share sheet, or copies the link where there is none. */
export async function shareLink(title: string, text: string): Promise<void> {
  const url = location.href;
  if (navigator.share) {
    try {
      await navigator.share({ title, text, url });
    } catch {
      // Closing the share sheet is not an error.
    }
    return;
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('Link copied');
  } catch {
    window.prompt('Copy this link to share:', url);
  }
}
