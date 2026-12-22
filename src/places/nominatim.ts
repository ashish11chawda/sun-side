import { httpGet, parseJson } from '../routes/http.ts';
import { ServerError, type Place } from '../routes/types.ts';
import { dedupe } from './photon.ts';

const NOMINATIM = 'https://nominatim.openstreetmap.org/search';

interface NominatimHit {
  lat: string;
  lon: string;
  name?: string;
  display_name?: string;
  category?: string;
  address?: { city?: string; town?: string; village?: string; county?: string; state_district?: string; state?: string };
}

export function hitToPlace(hit: NominatimHit): Place | null {
  const name = hit.name || hit.display_name?.split(',')[0];
  const lat = Number(hit.lat);
  const lng = Number(hit.lon);
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const a = hit.address ?? {};
  const detail = [a.city ?? a.town ?? a.village ?? a.county ?? a.state_district, a.state]
    .filter((part, i, all): part is string => Boolean(part) && part !== name && all.indexOf(part) === i)
    .join(', ');
  return { name, detail: detail || undefined, lat, lng, station: hit.category === 'railway' };
}

/**
 * Backup place search, for when Photon is not answering. Nominatim's usage
 * policy forbids search-as-you-type, so call this only when the person asks
 * for a search, never on a keystroke.
 */
export async function backupSearch(text: string, stationsFirst: boolean, signal?: AbortSignal): Promise<Place[]> {
  const url = `${NOMINATIM}?q=${encodeURIComponent(text)}&format=jsonv2&countrycodes=in&limit=8&accept-language=en&addressdetails=1`;
  const res = await httpGet(url, 15_000, signal);
  if (!res.ok) throw new ServerError(`Backup place search answered ${res.status}.`);
  const places = parseJson<NominatimHit[]>(res.text)
    .map(hitToPlace)
    .filter((p): p is Place => p !== null);
  if (stationsFirst) places.sort((a, b) => Number(b.station) - Number(a.station));
  return dedupe(places).slice(0, 6);
}
