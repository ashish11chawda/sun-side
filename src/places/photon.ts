import { distanceM, type LatLng } from '../core/geo.ts';
import { httpGet, parseJson } from '../routes/http.ts';
import { ServerError, type Place } from '../routes/types.ts';

const PHOTON = 'https://photon.komoot.io';
/** India, with a little of its neighbours. */
const INDIA_BBOX = '68.1,6.5,97.4,35.7';
const STATION_TAGS = '&osm_tag=railway:station&osm_tag=railway:halt';

interface PhotonFeature {
  geometry: { coordinates: [number, number] };
  properties: {
    name?: string;
    osm_key?: string;
    street?: string;
    district?: string;
    city?: string;
    county?: string;
    state?: string;
    country?: string;
    countrycode?: string;
  };
}

interface PhotonResponse {
  features?: PhotonFeature[];
}

export function toPlace(feature: PhotonFeature): Place | null {
  const p = feature.properties;
  const name = p.name ?? p.street;
  if (!name) return null;
  const [lng, lat] = feature.geometry.coordinates;
  // A state is named only for places the data files under India. Elsewhere the data's
  // own state names include ones India does not recognise, so the town alone is shown.
  const state = p.countrycode === 'IN' ? p.state : undefined;
  const detail = [p.city ?? p.district ?? p.county, state]
    .filter((part, i, all): part is string => Boolean(part) && part !== name && all.indexOf(part) === i)
    .join(', ');
  return { name, detail: detail || undefined, lat, lng, station: p.osm_key === 'railway' };
}

/** Drops results that repeat an earlier one: same name within 500 m, as with one node per metro line. */
export function dedupe(places: Place[]): Place[] {
  const out: Place[] = [];
  for (const place of places) {
    const repeat = out.some((kept) => kept.name === place.name && distanceM(kept, place) < 500);
    if (!repeat) out.push(place);
  }
  return out;
}

async function query(path: string, signal?: AbortSignal): Promise<Place[]> {
  const res = await httpGet(`${PHOTON}${path}`, 12_000, signal);
  if (!res.ok) throw new ServerError(`Place search answered ${res.status}.`);
  const features = parseJson<PhotonResponse>(res.text).features ?? [];
  return features.map(toPlace).filter((p): p is Place => p !== null);
}

/**
 * Place search in India. With `stationsFirst`, railway and metro stations
 * lead the list and other places only fill it up.
 */
export async function searchPlaces(text: string, stationsFirst: boolean, signal?: AbortSignal): Promise<Place[]> {
  const base = `/api/?q=${encodeURIComponent(text)}&lang=en&bbox=${INDIA_BBOX}`;
  if (!stationsFirst) return dedupe(await query(`${base}&limit=7`, signal)).slice(0, 6);

  const stations = dedupe(await query(`${base}&limit=7${STATION_TAGS}`, signal));
  if (stations.length >= 4) return stations.slice(0, 6);
  try {
    const others = await query(`${base}&limit=6`, signal);
    return dedupe([...stations, ...others]).slice(0, 6);
  } catch (err) {
    // The stations already found are worth showing even if the fill-up request fails.
    if (stations.length === 0 || signal?.aborted) throw err;
    return stations;
  }
}

/** Station nodes within `radiusKm` of a point, nearest first. One station can have a node per line. */
export async function nearbyStations(point: LatLng, radiusKm: number, signal?: AbortSignal): Promise<Place[]> {
  const path = `/reverse?lat=${point.lat.toFixed(5)}&lon=${point.lng.toFixed(5)}&lang=en&radius=${radiusKm}&limit=6${STATION_TAGS}`;
  const places = await query(path, signal);
  return places.sort((a, b) => distanceM(point, a) - distanceM(point, b));
}

/** The name of whatever is at a point, for map taps and "my location". Null when nothing is close. */
export async function placeAt(point: LatLng, signal?: AbortSignal): Promise<Place | null> {
  const path = `/reverse?lat=${point.lat.toFixed(5)}&lon=${point.lng.toFixed(5)}&lang=en&radius=2&limit=1`;
  const [place] = await query(path, signal);
  return place ? { ...place, lat: point.lat, lng: point.lng } : null;
}
