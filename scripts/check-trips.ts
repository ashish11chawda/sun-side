// Live check of real trips against the public routing and search servers.
// Run with: npm run check:trips
import { bearingDeg, compass } from '../src/core/geo.ts';
import { analyseSunSide } from '../src/core/sunSide.ts';
import { formatDuration, formatTime, istDate } from '../src/core/time.ts';
import { searchPlaces } from '../src/places/photon.ts';
import { planRoute } from '../src/routes/index.ts';
import { timeRoute } from '../src/routes/timing.ts';
import { modeInfo, type Mode, type Place } from '../src/routes/types.ts';

interface Trip {
  mode: Mode;
  from: string;
  to: string;
  depart: string;
  arrive?: string;
  /** Known [lat, lng] of both ends, used when the place search is not answering. */
  at?: [[number, number], [number, number]];
}

const DATE = process.argv[2] ?? '2026-12-24';

const TRIPS: Trip[] = [
  { mode: 'bus', from: 'Dadar', to: 'Swargate', depart: '08:00' },
  { mode: 'train', from: 'Hazrat Nizamuddin', to: 'Agra Cantt', depart: '08:10', arrive: '09:50' },
  { mode: 'train', from: 'Chennai Central', to: 'KSR Bengaluru', depart: '06:00', arrive: '10:25', at: [[13.0827, 80.2755], [12.9781, 77.5676]] },
  { mode: 'train', from: 'Mumbai CSMT', to: 'Pune Junction', depart: '17:10', arrive: '20:25' },
  { mode: 'local', from: 'Churchgate', to: 'Borivali', depart: '09:00', arrive: '10:05' },
  { mode: 'metro', from: 'Nadaprabhu Kempegowda Station, Majestic', to: 'Indiranagar', depart: '09:00', at: [[12.97571, 77.57288], [12.97833, 77.63866]] },
  { mode: 'metro', from: 'Rajiv Chowk', to: 'Hauz Khas', depart: '09:00', at: [[28.63271, 77.21931], [28.54426, 77.20671]] },
  { mode: 'metro', from: 'Rajiv Chowk', to: 'Noida Sector 18', depart: '16:00' },
  { mode: 'metro', from: 'Ghatkopar', to: 'Versova', depart: '16:30', at: [[19.08681, 72.90805], [19.13025, 72.82138]] },
  { mode: 'metro', from: 'Chennai Central', to: 'Guindy', depart: '08:30', at: [[13.08173, 80.27392], [13.05212, 80.23113]] },
  { mode: 'ferry', from: 'Gateway of India', to: 'Mandwa', depart: '10:00', arrive: '11:00', at: [[18.922, 72.8347], [18.803, 72.882]] },
  { mode: 'cab', from: 'Koramangala', to: 'Kempegowda International Airport', depart: '22:30' },
];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const only = process.argv[3]?.split(',').map(Number);

for (const [index, trip] of TRIPS.entries()) {
  if (only && !only.includes(index)) continue;
  try {
    await check(trip);
  } catch (err) {
    console.log(`${trip.mode}: ${trip.from} -> ${trip.to}: ${(err as Error).message}`);
  }
  await wait(1500);
}

async function check(trip: Trip): Promise<void> {
  const mode = modeInfo(trip.mode);
  const from = await find(trip, 0, mode.stations);
  const to = await find(trip, 1, mode.stations);
  if (!from || !to) {
    console.log(`${trip.mode}: ${trip.from} -> ${trip.to}: place not found (${from?.name} / ${to?.name})`);
    return;
  }
  const raw = await planRoute(mode, [from, to]);
  const depart = istDate(DATE, trip.depart);
  const arrive = trip.arrive ? istDate(DATE, trip.arrive) : null;
  const route = timeRoute(raw, depart, arrive, mode);
  const sun = analyseSunSide(route.points);
  const heading = compass(bearingDeg(from, to));
  const answer =
    sun.recommendation === 'either'
      ? `either side (${sun.reason})`
      : `sit ${sun.recommendation}, ${sun.shadePct}% shade`;
  console.log(
    `${trip.mode.padEnd(6)} ${from.name} -> ${to.name} | ${route.source}${route.approximate ? ` (approx: ${route.fallback})` : ''} ` +
      `${(route.distanceM / 1000).toFixed(1)} km, ${route.points.length} pts, heading ${heading} | ` +
      `${formatTime(route.depart)} to ${formatTime(route.arrive)}${route.arrivalEstimated ? ' (est.)' : ''} ` +
      `${formatDuration(sun.tripMs)}, daylight ${formatDuration(sun.daylightMs)} | ${answer}`,
  );
}

/** The first search hit for one end of a trip, or its known coordinates when the search is not answering. */
async function find(trip: Trip, end: 0 | 1, stationsFirst: boolean): Promise<Place | undefined> {
  const name = end === 0 ? trip.from : trip.to;
  try {
    return (await searchPlaces(name, stationsFirst))[0];
  } catch (err) {
    if (!trip.at) throw err;
    const [lat, lng] = trip.at[end];
    return { name, lat, lng };
  }
}
