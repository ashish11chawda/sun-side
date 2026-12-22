import type { LatLng } from '../core/geo.ts';
import type { TimedPoint } from '../core/sunSide.ts';

export type Mode = 'bus' | 'cab' | 'auto' | 'train' | 'local' | 'metro' | 'tram' | 'ferry';

export type Router = 'road' | 'rail' | 'metro' | 'line';

export interface ModeInfo {
  id: Mode;
  label: string;
  router: Router;
  /** Typical door-to-door speed, used only when no arrival time is given. */
  speedKmh: number;
  /** How much slower than a car on the same road, used only when no arrival time is given. */
  roadFactor: number;
  /** Seats run along the walls, so "sit on the left" does not mean shade. */
  sidewaysSeats: boolean;
  /** Runs on track, so stations are searched first. */
  stations: boolean;
}

export const MODES: ModeInfo[] = [
  { id: 'bus', label: 'Bus', router: 'road', speedKmh: 35, roadFactor: 1.25, sidewaysSeats: false, stations: false },
  { id: 'train', label: 'Train', router: 'rail', speedKmh: 55, roadFactor: 1, sidewaysSeats: false, stations: true },
  { id: 'metro', label: 'Metro', router: 'metro', speedKmh: 32, roadFactor: 1, sidewaysSeats: true, stations: true },
  { id: 'cab', label: 'Cab', router: 'road', speedKmh: 45, roadFactor: 1, sidewaysSeats: false, stations: false },
  { id: 'auto', label: 'Auto', router: 'road', speedKmh: 25, roadFactor: 1.3, sidewaysSeats: false, stations: false },
  { id: 'local', label: 'Local train', router: 'rail', speedKmh: 35, roadFactor: 1, sidewaysSeats: false, stations: true },
  { id: 'tram', label: 'Tram', router: 'metro', speedKmh: 15, roadFactor: 1, sidewaysSeats: true, stations: true },
  { id: 'ferry', label: 'Ferry', router: 'line', speedKmh: 18, roadFactor: 1, sidewaysSeats: false, stations: false },
];

export const modeInfo = (id: Mode): ModeInfo => MODES.find((m) => m.id === id) ?? MODES[0];

export const isMode = (value: string | null): value is Mode => MODES.some((m) => m.id === value);

export interface Place extends LatLng {
  name: string;
  /** City and state, for telling two places with the same name apart. */
  detail?: string;
  /** A railway or metro station. */
  station?: boolean;
}

export type RouteSource = 'osrm' | 'brouter' | 'line';

/** Why a straight line was drawn instead of a real route. */
export type FallbackReason =
  /** This transport is always drawn as a straight line. */
  | 'mode'
  /** The routing server answered but found no route. */
  | 'no-route'
  /** The routing server did not answer, or answered with an error. */
  | 'server';

/** A route before times are attached. */
export interface RawRoute {
  coords: LatLng[];
  /** Seconds for each segment between consecutive coords, when the router knows them. */
  segSeconds?: number[];
  source: RouteSource;
  /** True when the path is a straight line, not the real road or track. */
  approximate: boolean;
  distanceM: number;
  fallback?: FallbackReason;
}

/** The one route format every transport ends up in: points plus the time you reach each. */
export interface TimedRoute extends RawRoute {
  points: TimedPoint[];
  depart: Date;
  arrive: Date;
  /** True when the arrival time was worked out, not given. */
  arrivalEstimated: boolean;
}

/** A routing or search server could not be reached or refused the request. */
export class ServerError extends Error {}

/** The routing server answered, but there is no route between the points. */
export class NoRouteError extends Error {}
