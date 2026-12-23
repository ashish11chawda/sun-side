import { AttributionControl, LngLat, Map as GlMap, NavigationControl, type CustomLayerInterface } from 'maplibre-gl';
import { norm360, toRad, type LatLng } from '../core/geo.ts';
import {
  dayTone,
  domePoint,
  localFrame,
  metresPerPixel,
  nearestIndex,
  projectLine,
  projectPoint,
  type LocalFrame,
  type Mat4,
  type ScreenPoint,
  type Vec3,
} from '../core/sky3d.ts';
import { shadowOf, type DayPath, type SkySample } from '../core/sunPath.ts';
import { formatMinutes } from '../core/time.ts';
import { indiaStyle } from './basemap/style.ts';

// The sun's path in 3D: a tilted map of the place, with the sky drawn over it
// as a dome. The map library tilts and turns the map; everything about the sun
// is drawn on a canvas on top, each point placed with the map's own camera
// matrix so the two stay locked together.
//
// There are two ways to look at it. "orbit" looks down on the place from
// outside, with the dome standing on the map. "eye" puts the camera where a
// person's eyes would be at the place, looking out at the horizon and up at
// the sky, with the same path drawn across it.
//
// The map uses the same style as the flat one (basemap/style.ts), so India's
// boundary and the rules about labels hold here too.

export interface SceneData {
  place: LatLng;
  /** The day being shown. */
  path: DayPath;
  /** Other days drawn faintly for comparison, such as the longest and shortest of the year. */
  seasons: Array<{ label: string; path: DayPath }>;
}

/** Looking down on the place from outside, or out from it at eye level. */
export type SceneMode = 'orbit' | 'eye';

export interface SunScene {
  setMode(mode: SceneMode): void;
  /** At eye level, keeps turning to face the sun as the time changes, until the person looks elsewhere. */
  follow(on: boolean): void;
  /** What to draw. `fly` moves the camera to the place; leave it off when only the day changed. */
  setData(data: SceneData | null, fly: boolean): void;
  /** The sun at the chosen moment. */
  setNow(now: SkySample | null): void;
  /** Call after the scene's box is shown or changes size. */
  resize(): void;
  /** Dragging the sun along its path picks a time. `done` is true when the finger lifts. */
  onPickTime(handler: (minutes: number, done: boolean) => void): void;
  /** A tap on the ground picks a place. */
  onTap(handler: (point: LatLng) => void): void;
  /** The person has turned, tilted, zoomed or grabbed something: the hint has done its job. */
  onTouched(handler: () => void): void;
}

const INDIA: [number, number] = [79.5, 22.5];
const START_PITCH = 58;
const START_BEARING = -20;
const MAX_PITCH = 76;
/** Close enough to see streets and buildings around the place. */
const PLACE_ZOOM = 15.6;
const ORBIT_MAX_ZOOM = 19;

/** Eye height of someone standing, in metres. */
const EYE_HEIGHT_M = 1.7;
/**
 * The map's camera is set by the point it looks at. At eye level that point is this far along
 * the line of sight: near enough that the streets around are drawn in detail.
 */
const EYE_FOCUS_M = 200;
/** How far away the sky is drawn. Only the direction matters, since the eye is at its centre. */
const EYE_SKY_M = 2000;
/** Field of view at eye level, top to bottom, in degrees: wide enough to take in horizon and sun together. */
const EYE_FOV = { start: 62, min: 28, max: 92 };
/** How far down and up the eye may look, in degrees from the horizon. */
const EYE_TILT = { min: -12, max: 84 };
/** Buildings between the eye and the sky are drawn see-through at eye level. */
const EYE_BUILDING_OPACITY = 0.26;

const INK = '#231f20';
const PATH = '#f08c00';
const PATH_DEEP = '#c75f00';
const SUN = '#ffc400';

/** How near the pointer must be to grab the sun, or the path, in pixels. */
const GRAB_SUN = 30;
const GRAB_PATH = 14;
/** A press that moves less than this is a tap. */
const TAP_SLOP = 6;

const reducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** "7a", "12p", "3p" */
function hourLabel(minutes: number): string {
  const h = Math.round(minutes / 60) % 24;
  return `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? 'a' : 'p'}`;
}

/** Builds the scene inside `root`, or returns null where the browser cannot draw it. */
export function createSunScene(root: HTMLElement): SunScene | null {
  const mapBox = document.createElement('div');
  mapBox.className = 'scene-map';
  const canvas = document.createElement('canvas');
  canvas.className = 'scene-overlay';
  canvas.setAttribute('aria-hidden', 'true');
  root.prepend(mapBox, canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  let map: GlMap;
  try {
    map = new GlMap({
      container: mapBox,
      style: indiaStyle(new URL('india-boundary.geojson', document.baseURI).href),
      center: INDIA,
      zoom: 3.6,
      minZoom: 3,
      maxZoom: ORBIT_MAX_ZOOM,
      maxPitch: MAX_PITCH,
      attributionControl: false,
      // One finger turns the scene (below), so the map's own one-finger gestures are off
      // while a place is shown. Zooming keeps the place in the middle.
      dragRotate: false,
      touchPitch: false,
      keyboard: false,
      boxZoom: false,
      doubleClickZoom: false,
      scrollZoom: { around: 'center' },
      touchZoomRotate: { around: 'center' },
    });
  } catch {
    mapBox.remove();
    canvas.remove();
    return null;
  }
  map.addControl(
    new AttributionControl({
      compact: true,
      customAttribution:
        'India boundary: Survey of India, via <a href="https://github.com/datameet/maps/tree/master/Country" target="_blank" rel="noopener">DataMeet</a>',
    }),
    'bottom-right',
  );
  map.addControl(new NavigationControl({ showCompass: true, showZoom: true, visualizePitch: true }), 'top-left');
  // On a narrow screen the credits open as a strip across the bottom, over the play button. The map
  // library folds them into their "i" button at the first touch; here they start folded.
  if (root.getBoundingClientRect().width < 640) {
    const credits = mapBox.querySelector('.maplibregl-ctrl-attrib');
    credits?.classList.remove('maplibregl-compact-show');
    credits?.removeAttribute('open');
  }

  const stage = map.getCanvasContainer();
  stage.tabIndex = 0;
  stage.setAttribute('role', 'application');
  stage.setAttribute('aria-label', '3D view of the sun’s path. Arrow keys turn and tilt it, plus and minus zoom.');

  const orbitFov = map.getVerticalFieldOfView();
  /** The way the person asked to look at the scene. With no place chosen yet there is only the map, seen from outside. */
  let wanted: SceneMode = 'orbit';
  /** The way the map is set up right now. */
  let applied: SceneMode = 'orbit';
  /** Where the eye is looking: compass direction, degrees above the horizon, and field of view. */
  const look = { yaw: 180, tilt: 15, fov: EYE_FOV.start };
  let following = false;
  /** Set on arriving at eye level before the time is known: face the sun as soon as it is. */
  let facePending = false;
  /** The outside view to come back to. */
  let orbitCamera: { zoom: number; pitch: number; bearing: number } | null = null;
  /** True once the outside camera has been brought to a place; until then it shows the whole country. */
  let orbitSettled = false;
  /** Layers whose look changes at eye level, with what they had before. */
  let labelLayers: string[] = [];
  let buildingLayers: Array<{ id: string; opacity: number }> = [];

  let data: SceneData | null = null;
  let now: SkySample | null = null;
  let matrix: Mat4 | null = null;
  let styleReady = false;
  let width = 0;
  let height = 0;
  let pickTime: (minutes: number, done: boolean) => void = () => {};
  let tap: (point: LatLng) => void = () => {};
  let touched: () => void = () => {};

  // What the last drawing put on screen, for the pointer to grab.
  let sunAt: ScreenPoint | null = null;
  let pathAt: Array<{ minutes: number; at: ScreenPoint | null }> = [];

  // --- the camera matrix ------------------------------------------------------
  // A layer that draws nothing: the map hands every layer its camera for the frame,
  // and the drawing on top is redone with it, so it never lags the map.
  const probe: CustomLayerInterface = {
    id: 'sun-scene-camera',
    type: 'custom',
    render(_gl, args) {
      matrix = args.defaultProjectionData.mainMatrix;
      draw();
    },
  };
  map.on('load', () => {
    styleReady = true;
    const layers = map.getStyle().layers;
    labelLayers = layers.filter((layer) => layer.type === 'symbol').map((layer) => layer.id);
    buildingLayers = layers
      .filter((layer) => layer.type === 'fill-extrusion')
      .map((layer) => {
        const opacity = map.getPaintProperty(layer.id, 'fill-extrusion-opacity');
        return { id: layer.id, opacity: typeof opacity === 'number' ? opacity : 1 };
      });
    map.addLayer(probe);
    dress();
    light();
  });

  // --- eye level --------------------------------------------------------------
  /** Names lying flat on the ground are unreadable from eye level, and walls would hide the sky. */
  function dress(): void {
    if (!styleReady) return;
    const eye = applied === 'eye';
    for (const id of labelLayers) map.setLayoutProperty(id, 'visibility', eye ? 'none' : 'visible');
    for (const { id, opacity } of buildingLayers) map.setPaintProperty(id, 'fill-extrusion-opacity', eye ? EYE_BUILDING_OPACITY : opacity);
  }

  /** Puts the camera at eye height over the place, looking the way `look` says. */
  function aimEye(): void {
    if (!data) return;
    const { lat, lng } = data.place;
    const flat = EYE_FOCUS_M * Math.cos(toRad(look.tilt));
    const metresPerDegree = 111_195;
    const to = new LngLat(
      lng + (flat * Math.sin(toRad(look.yaw))) / (metresPerDegree * Math.cos(toRad(lat))),
      lat + (flat * Math.cos(toRad(look.yaw))) / metresPerDegree,
    );
    map.jumpTo(map.calculateCameraOptionsFromTo(new LngLat(lng, lat), EYE_HEIGHT_M, to, EYE_HEIGHT_M + EYE_FOCUS_M * Math.sin(toRad(look.tilt))));
  }

  /** Turns to face the sun, with the horizon still in view below it. */
  function faceSun(): void {
    if (!now) return;
    look.yaw = now.azimuth;
    // A low sun sits above the middle with the horizon below it. A high sun cannot share the view
    // with the horizon, so the eye looks up far enough to keep the sun in the upper part of it.
    look.tilt = Math.max(6, Math.min(EYE_TILT.max, Math.max(now.altitude * 0.62, now.altitude - 0.3 * look.fov)));
  }

  function setLook(yaw: number, tilt: number, fov = look.fov): void {
    look.yaw = norm360(yaw);
    look.tilt = Math.max(EYE_TILT.min, Math.min(EYE_TILT.max, tilt));
    const nextFov = Math.max(EYE_FOV.min, Math.min(EYE_FOV.max, fov));
    if (nextFov !== look.fov) {
      look.fov = nextFov;
      map.setVerticalFieldOfView(nextFov);
    }
    aimEye();
  }

  /** Brings the map's set-up in line with the view that was asked for. */
  function syncMode(): void {
    const next: SceneMode = data ? wanted : 'orbit';
    if (next === applied) return;
    map.stop();
    if (next === 'eye') {
      orbitCamera = orbitSettled ? { zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() } : null;
      applied = 'eye';
      // The map's own zooming would move the camera off the spot; at eye level, zooming narrows the view.
      map.scrollZoom.disable();
      map.touchZoomRotate.disable();
      map.setMaxPitch(180);
      map.setMaxZoom(22);
      map.setCenterClampedToGround(false);
      map.setVerticalFieldOfView(look.fov);
      facePending = now === null;
      faceSun();
      aimEye();
    } else {
      applied = 'orbit';
      map.setVerticalFieldOfView(orbitFov);
      map.setCenterClampedToGround(true);
      const back = orbitCamera ?? { zoom: PLACE_ZOOM, pitch: START_PITCH, bearing: START_BEARING };
      if (data) {
        map.jumpTo({ center: [data.place.lng, data.place.lat], ...back });
        orbitSettled = true;
      } else {
        map.jumpTo({ pitch: 0, bearing: 0 });
      }
      map.setMaxPitch(MAX_PITCH);
      map.setMaxZoom(ORBIT_MAX_ZOOM);
      map.scrollZoom.enable({ around: 'center' });
      map.touchZoomRotate.enable({ around: 'center' });
    }
    root.classList.toggle('scene--eye', applied === 'eye');
    dress();
  }

  // --- drawing ----------------------------------------------------------------
  const font = (size: number, weight = 750): string => `${weight} ${size}px ${getComputedStyle(root).fontFamily}`;

  function trace(pieces: ScreenPoint[][]): void {
    ctx!.beginPath();
    for (const piece of pieces) {
      piece.forEach((p, i) => (i === 0 ? ctx!.moveTo(p.x, p.y) : ctx!.lineTo(p.x, p.y)));
    }
  }

  function stroke(pieces: ScreenPoint[][], colour: string, lineWidth: number, dash: number[] = []): void {
    if (!pieces.length) return;
    trace(pieces);
    ctx!.strokeStyle = colour;
    ctx!.lineWidth = lineWidth;
    ctx!.setLineDash(dash);
    ctx!.stroke();
    ctx!.setLineDash([]);
  }

  function label(text: string, at: ScreenPoint, size = 12, colour = INK, align: CanvasTextAlign = 'center'): void {
    ctx!.font = font(size);
    ctx!.textAlign = align;
    ctx!.textBaseline = 'middle';
    ctx!.lineJoin = 'round';
    ctx!.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx!.lineWidth = 3.5;
    ctx!.strokeText(text, at.x, at.y);
    ctx!.fillStyle = colour;
    ctx!.fillText(text, at.x, at.y);
  }

  /** A point pushed `by` pixels further from another, for setting a label beside its mark. */
  function away(from: ScreenPoint, p: ScreenPoint, by: number): ScreenPoint {
    const d = Math.hypot(p.x - from.x, p.y - from.y);
    if (d < 1) return { x: p.x, y: p.y - by };
    return { x: p.x + ((p.x - from.x) / d) * by, y: p.y + ((p.y - from.y) / d) * by };
  }

  function draw(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx!.clearRect(0, 0, width, height);
    sunAt = null;
    pathAt = [];
    if (!matrix || !data) return;
    const m = matrix;
    ctx!.lineCap = 'round';
    ctx!.lineJoin = 'round';

    // Night falls over the whole map, and the low sun warms it.
    if (now) {
      const tone = dayTone(now.altitude);
      if (tone.night > 0) {
        // At eye level most of the view is sky, which darkens by its own colour.
        ctx!.fillStyle = `rgba(14, 18, 46, ${((applied === 'eye' ? 0.34 : 0.58) * tone.night).toFixed(3)})`;
        ctx!.fillRect(0, 0, width, height);
      }
      if (tone.glow > 0 && now.altitude > -6) {
        ctx!.fillStyle = `rgba(255, 140, 50, ${(0.1 * tone.glow).toFixed(3)})`;
        ctx!.fillRect(0, 0, width, height);
      }
    }

    if (applied === 'eye') {
      drawEye(m);
      drawSunDown();
      return;
    }

    const frame: LocalFrame = localFrame(data.place);
    // The dome keeps its size on screen however far the map is zoomed.
    const onScreen = Math.max(96, Math.min(250, 0.33 * Math.min(width, height)));
    const R = onScreen * metresPerPixel(data.place.lat, map.getZoom());
    const point = (p: Vec3): ScreenPoint | null => projectPoint(m, p, width, height);
    const line = (points: Vec3[]): ScreenPoint[][] => projectLine(m, points, width, height);
    const sky = (azimuth: number, altitude: number, scale = 1): Vec3 => domePoint(frame, azimuth, altitude, R * scale);
    const centre = point(frame(0, 0, 0));
    if (!centre) return;

    // The horizon: a ring on the ground, with the compass round it.
    const ring: Vec3[] = [];
    for (let a = 0; a <= 360; a += 5) ring.push(sky(a, 0));
    const ringPieces = line(ring);
    if (ringPieces.length === 1) {
      trace(ringPieces);
      ctx!.fillStyle = 'rgba(255, 255, 255, 0.2)';
      ctx!.fill();
    }
    stroke(ringPieces, 'rgba(255, 255, 255, 0.9)', 4.5);
    stroke(ringPieces, INK, 1.75);
    for (let a = 0; a < 360; a += 30) {
      const tick = line([sky(a, 0), sky(a, 0, a % 90 === 0 ? 1.07 : 1.04)]);
      stroke(tick, 'rgba(255, 255, 255, 0.9)', 4);
      stroke(tick, INK, 1.75);
    }

    // The shape of the sky: two faint hoops over the top.
    for (const across of [0, 90]) {
      const hoop: Vec3[] = [];
      for (let alt = 0; alt <= 180; alt += 5) hoop.push(alt <= 90 ? sky(across, alt) : sky(across + 180, 180 - alt));
      stroke(line(hoop), 'rgba(35, 31, 32, 0.22)', 1, [2, 5]);
    }

    // Sunrise and sunset: lines along the ground to where they happen.
    const events: Array<[SkySample | null, string]> = [
      [data.path.rise, 'Rise'],
      [data.path.set, 'Set'],
    ];
    for (const [event] of events) {
      if (!event) continue;
      const to = line([frame(0, 0, 0), sky(event.azimuth, 0)]);
      stroke(to, 'rgba(255, 255, 255, 0.85)', 4);
      stroke(to, INK, 1.5, [5, 5]);
    }

    // Other days of the year, for comparison.
    for (const season of data.seasons) {
      for (const arc of season.path.arcs) stroke(line(arc.map((s) => sky(s.azimuth, s.altitude))), 'rgba(35, 31, 32, 0.5)', 1.5, [4, 5]);
      const top = point(sky(season.path.peak.azimuth, season.path.peak.altitude));
      if (top) label(season.label, away(centre, top, 12), 11, 'rgba(35, 31, 32, 0.78)');
    }

    // Today's path.
    for (const arc of data.path.arcs) {
      const pieces = line(arc.map((s) => sky(s.azimuth, s.altitude)));
      stroke(pieces, '#ffffff', 7.5);
      stroke(pieces, PATH, 4);
      for (const s of arc) pathAt.push({ minutes: s.minutes, at: point(sky(s.azimuth, s.altitude)) });
    }

    // A pole where you stand, and its shadow.
    const poleHeight = 0.2 * R;
    const top = point(frame(0, 0, poleHeight));
    const shadow = now ? shadowOf(now) : null;
    if (shadow) {
      const reach = Math.min(poleHeight * shadow.lengthRatio, 1.7 * R);
      const tip = sky(shadow.direction, 0, reach / R);
      stroke(line([frame(0, 0, 0), tip]), 'rgba(20, 18, 30, 0.5)', 7);
    }

    // The sun: where it is, how high, and the light it sends.
    if (now && now.altitude > 0) {
      const sun = sky(now.azimuth, now.altitude);
      const foot = sky(now.azimuth, 0, Math.cos((now.altitude * Math.PI) / 180));
      stroke(line([frame(0, 0, 0), foot]), PATH_DEEP, 1.75, [2, 5]);
      stroke(line([foot, sun]), PATH_DEEP, 1.75, [2, 5]);
      const ray = line([sun, frame(0, 0, poleHeight)]);
      stroke(ray, 'rgba(255, 255, 255, 0.7)', 4.5);
      stroke(ray, 'rgba(255, 176, 0, 0.95)', 2.25);
      sunAt = point(sun);
    }

    if (top) {
      stroke([[centre, top]], '#ffffff', 6.5);
      stroke([[centre, top]], INK, 3.5);
      ctx!.beginPath();
      ctx!.arc(top.x, top.y, 4.5, 0, Math.PI * 2);
      ctx!.fillStyle = INK;
      ctx!.fill();
      ctx!.strokeStyle = '#ffffff';
      ctx!.lineWidth = 1.75;
      ctx!.stroke();
    }

    // Hour marks on today's path: every hour when there is room, every second or third when they crowd.
    const marks = data.path.hours.map((s) => ({ s, at: point(sky(s.azimuth, s.altitude)) }));
    let widest = 0;
    for (let i = 1; i < marks.length; i++) {
      const a = marks[i - 1].at;
      const b = marks[i].at;
      if (a && b) widest = Math.max(widest, Math.hypot(b.x - a.x, b.y - a.y));
    }
    const every = widest >= 30 ? 1 : widest >= 15 ? 2 : 3;
    const domeMiddle = point(frame(0, 0, 0.45 * R)) ?? centre;
    for (const { s, at } of marks) {
      if (!at) continue;
      const hour = Math.round(s.minutes / 60);
      const labelled = hour % every === 0 && !(sunAt && Math.hypot(at.x - sunAt.x, at.y - sunAt.y) < 26);
      ctx!.beginPath();
      ctx!.arc(at.x, at.y, labelled ? 3.4 : 2.4, 0, Math.PI * 2);
      ctx!.fillStyle = '#ffffff';
      ctx!.fill();
      ctx!.strokeStyle = PATH_DEEP;
      ctx!.lineWidth = 2;
      ctx!.stroke();
      if (labelled) label(hourLabel(s.minutes), away(domeMiddle, at, 14), 11.5);
    }

    // Compass letters, and the rise and set times beyond them.
    for (const [letter, azimuth] of [
      ['N', 0],
      ['E', 90],
      ['S', 180],
      ['W', 270],
    ] as Array<[string, number]>) {
      const at = point(sky(azimuth, 0, 1.17));
      if (at) label(letter, at, 13.5, letter === 'N' ? '#b42318' : INK);
    }
    for (const [event, word] of events) {
      if (!event) continue;
      const at = point(sky(event.azimuth, 0, 1.4));
      if (at) label(`${word} ${formatMinutes(event.minutes)}`, at, 12);
    }

    if (sunAt && now) drawSun(sunAt, now, 11.5);
    drawSunDown();
  }

  /** With the sun below the horizon there is nothing to see of it, so say where it has gone and when it is back. */
  function drawSunDown(): void {
    if (!data || !now || now.altitude > 0) return;
    const { rise, set } = data.path;
    let text = 'The sun is down';
    if (rise && now.minutes < rise.minutes) text += ` · rises ${formatMinutes(rise.minutes)}`;
    else if (set && now.minutes > set.minutes) text += ` · set at ${formatMinutes(set.minutes)}`;
    ctx!.font = font(13);
    const half = ctx!.measureText(text).width / 2 + 12;
    const at = { x: width / 2, y: 88 };
    ctx!.fillStyle = 'rgba(255, 255, 255, 0.94)';
    ctx!.beginPath();
    ctx!.roundRect(at.x - half, at.y - 15, half * 2, 30, 15);
    ctx!.fill();
    ctx!.textAlign = 'center';
    ctx!.textBaseline = 'middle';
    ctx!.fillStyle = INK;
    ctx!.fillText(text, at.x, at.y + 0.5);
  }

  function drawSun(at: ScreenPoint, sample: SkySample, radius: number): void {
    const reach = radius * 3;
    const glow = ctx!.createRadialGradient(at.x, at.y, radius * 0.35, at.x, at.y, reach);
    glow.addColorStop(0, 'rgba(255, 214, 64, 0.85)');
    glow.addColorStop(1, 'rgba(255, 196, 0, 0)');
    ctx!.fillStyle = glow;
    ctx!.beginPath();
    ctx!.arc(at.x, at.y, reach, 0, Math.PI * 2);
    ctx!.fill();
    ctx!.beginPath();
    ctx!.arc(at.x, at.y, radius, 0, Math.PI * 2);
    ctx!.fillStyle = SUN;
    ctx!.fill();
    ctx!.strokeStyle = '#ffffff';
    ctx!.lineWidth = 2.75;
    ctx!.stroke();
    label(`${formatMinutes(Math.round(sample.minutes))} · ${Math.round(sample.altitude)}°`, { x: at.x, y: at.y - radius - 15 }, 12.5);
  }

  /** The sky as seen standing at the place: the horizon with the compass along it, and the sun's path above. */
  function drawEye(m: Mat4): void {
    if (!data) return;
    const frame = localFrame(data.place);
    // The eye is the centre of this sky, so each direction lands where it would for a real, far-off sun.
    const sky = (azimuth: number, altitude: number): Vec3 => {
      const flat = EYE_SKY_M * Math.cos(toRad(altitude));
      return frame(flat * Math.sin(toRad(azimuth)), flat * Math.cos(toRad(azimuth)), EYE_HEIGHT_M + EYE_SKY_M * Math.sin(toRad(altitude)));
    };
    const point = (p: Vec3): ScreenPoint | null => projectPoint(m, p, width, height);
    const line = (points: Vec3[]): ScreenPoint[][] => projectLine(m, points, width, height);
    const onScreen = (p: ScreenPoint | null): p is ScreenPoint => p !== null && p.x > -40 && p.x < width + 40 && p.y > -40 && p.y < height + 40;
    const circle = (altitude: number): Vec3[] => {
      const points: Vec3[] = [];
      for (let a = 0; a <= 360; a += 3) points.push(sky(a, altitude));
      return points;
    };

    // How high: faint lines a third and two thirds of the way up the sky.
    for (const altitude of [30, 60]) {
      stroke(line(circle(altitude)), 'rgba(35, 31, 32, 0.28)', 1, [3, 6]);
      const at = point(sky(look.yaw, altitude));
      if (onScreen(at)) label(`${altitude}°`, { x: at.x, y: at.y - 9 }, 11, 'rgba(35, 31, 32, 0.7)');
    }

    // The horizon, with the compass along it.
    const horizon = line(circle(0));
    stroke(horizon, 'rgba(255, 255, 255, 0.9)', 4.5);
    stroke(horizon, INK, 1.75);
    const winds = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    for (let a = 0; a < 360; a += 15) {
      const main = a % 45 === 0;
      const tick = line([sky(a, 0), sky(a, main ? 2.2 : 1.1)]);
      stroke(tick, 'rgba(255, 255, 255, 0.9)', 4);
      stroke(tick, INK, 1.75);
      if (!main) continue;
      const at = point(sky(a, -3.4));
      const cardinal = a % 90 === 0;
      if (onScreen(at)) label(winds[a / 45], at, cardinal ? 15 : 12, a === 0 ? '#b42318' : INK);
    }

    // Other days of the year, for comparison.
    for (const season of data.seasons) {
      for (const arc of season.path.arcs) stroke(line(arc.map((s) => sky(s.azimuth, s.altitude))), 'rgba(35, 31, 32, 0.5)', 1.5, [4, 5]);
      const top = point(sky(season.path.peak.azimuth, season.path.peak.altitude));
      if (onScreen(top)) label(season.label, { x: top.x, y: top.y - 12 }, 11, 'rgba(35, 31, 32, 0.78)');
    }

    // Today's path.
    for (const arc of data.path.arcs) {
      const pieces = line(arc.map((s) => sky(s.azimuth, s.altitude)));
      stroke(pieces, '#ffffff', 8.5);
      stroke(pieces, PATH, 4.5);
      for (const s of arc) pathAt.push({ minutes: s.minutes, at: point(sky(s.azimuth, s.altitude)) });
    }

    sunAt = now && now.altitude > 0 ? point(sky(now.azimuth, now.altitude)) : null;

    for (const s of data.path.hours) {
      const at = point(sky(s.azimuth, s.altitude));
      if (!onScreen(at)) continue;
      // An hour mark right next to sunrise or sunset would sit under that label.
      const crowded = [data.path.rise, data.path.set].some((event) => event !== null && Math.abs(s.minutes - event.minutes) < 45);
      const clear = !crowded && !(sunAt && Math.hypot(at.x - sunAt.x, at.y - sunAt.y) < 46);
      ctx!.beginPath();
      ctx!.arc(at.x, at.y, 4, 0, Math.PI * 2);
      ctx!.fillStyle = '#ffffff';
      ctx!.fill();
      ctx!.strokeStyle = PATH_DEEP;
      ctx!.lineWidth = 2;
      ctx!.stroke();
      if (clear) label(hourLabel(s.minutes), { x: at.x, y: at.y + 17 }, 12);
    }

    for (const [event, word] of [
      [data.path.rise, 'Rise'],
      [data.path.set, 'Set'],
    ] as Array<[SkySample | null, string]>) {
      if (!event) continue;
      const at = point(sky(event.azimuth, 0));
      if (!onScreen(at)) continue;
      ctx!.beginPath();
      ctx!.arc(at.x, at.y, 5, 0, Math.PI * 2);
      ctx!.fillStyle = PATH;
      ctx!.fill();
      ctx!.strokeStyle = '#ffffff';
      ctx!.lineWidth = 2;
      ctx!.stroke();
      label(`${word} ${formatMinutes(event.minutes)}`, { x: at.x, y: at.y - 16 }, 12);
    }

    if (sunAt && now) drawSun(sunAt, now, 16);
  }

  // --- light and sky ----------------------------------------------------------
  let litFor = '';
  /** Lights the buildings from where the sun is, and colours the sky for the hour. */
  function light(): void {
    if (!styleReady) return;
    const altitude = now ? now.altitude : 45;
    const azimuth = now ? now.azimuth : 180;
    const key = `${Math.round(altitude * 2)}|${Math.round(azimuth)}`;
    if (key === litFor) return;
    litFor = key;
    const tone = dayTone(altitude);
    const up = altitude > 0;
    map.setLight({
      anchor: 'map',
      // Distance, compass direction, and angle down from straight overhead.
      position: [1.5, up ? azimuth : 0, up ? Math.max(5, Math.min(85, 90 - altitude)) : 20],
      color: tone.glow > 0.4 ? '#ffe2b8' : '#ffffff',
      intensity: 0.15 + 0.3 * (1 - tone.night),
    });
    map.setSky({
      'sky-color': tone.sky,
      'horizon-color': tone.horizon,
      'fog-color': tone.horizon,
      'sky-horizon-blend': 0.7,
      'horizon-fog-blend': 0.6,
      'fog-ground-blend': 0.2,
      'atmosphere-blend': 0,
    });
  }

  // --- pointer: turn the scene, drag the sun, tap a place ---------------------
  type Mode = 'idle' | 'turn' | 'time' | 'pan';
  let mode: Mode = 'idle';
  let pointerId = -1;
  let start = { x: 0, y: 0, bearing: 0, pitch: 0, yaw: 0, tilt: 0 };
  let moved = false;
  const fingers = new Map<number, ScreenPoint>();
  /** Two fingers at eye level: how far apart they started, and the field of view then. */
  let pinch: { spread: number; fov: number } | null = null;
  const spread = (): number => {
    const [a, b] = [...fingers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };

  const local = (event: PointerEvent): ScreenPoint => {
    const box = stage.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };

  /** The time on today's path nearest the pointer, if the pointer is on the sun or the path. */
  function grab(p: ScreenPoint): number | null {
    if (!pathAt.length) return null;
    const onSun = sunAt !== null && Math.hypot(p.x - sunAt.x, p.y - sunAt.y) <= GRAB_SUN;
    const near = nearestIndex(pathAt.map((s) => s.at), p.x, p.y);
    if (near.index < 0) return null;
    return onSun || near.distance <= GRAB_PATH ? pathAt[near.index].minutes : null;
  }

  function pickAt(p: ScreenPoint, done: boolean): void {
    const near = nearestIndex(pathAt.map((s) => s.at), p.x, p.y);
    if (near.index >= 0) pickTime(pathAt[near.index].minutes, done);
  }

  stage.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'touch') fingers.set(event.pointerId, local(event));
    // A second finger means a pinch. From outside that is the map's own zoom; at eye level it narrows the view.
    if (fingers.size > 1) {
      mode = 'idle';
      pinch = applied === 'eye' && fingers.size === 2 ? { spread: spread(), fov: look.fov } : null;
      return;
    }
    if (!event.isPrimary || event.button !== 0) return;
    const p = local(event);
    pointerId = event.pointerId;
    moved = false;
    start = { x: p.x, y: p.y, bearing: map.getBearing(), pitch: map.getPitch(), yaw: look.yaw, tilt: look.tilt };
    if (!data) {
      mode = 'pan';
      return;
    }
    mode = grab(p) === null ? 'turn' : 'time';
    try {
      stage.setPointerCapture(event.pointerId);
    } catch {
      // Without capture the drag still works while the pointer stays over the scene.
    }
    map.stop();
    if (mode === 'time') {
      touched();
      pickAt(p, false);
    }
  });

  stage.addEventListener('pointermove', (event) => {
    const p = local(event);
    if (fingers.has(event.pointerId)) fingers.set(event.pointerId, p);
    if (pinch && fingers.size === 2) {
      touched();
      following = false;
      setLook(look.yaw, look.tilt, pinch.fov * (pinch.spread / Math.max(1, spread())));
      return;
    }
    if (mode === 'idle' || event.pointerId !== pointerId) {
      if (event.pointerType === 'mouse') stage.style.cursor = data && grab(p) !== null ? 'grab' : '';
      return;
    }
    if (!moved && Math.hypot(p.x - start.x, p.y - start.y) < TAP_SLOP) return;
    if (!moved) touched();
    moved = true;
    if (mode === 'time') {
      stage.style.cursor = 'grabbing';
      pickAt(p, false);
    } else if (mode === 'turn' && applied === 'eye') {
      // The view follows the finger: one screen height is one field of view.
      stage.style.cursor = 'grabbing';
      following = false;
      const degreesPerPixel = look.fov / Math.max(1, height);
      setLook(start.yaw - (p.x - start.x) * degreesPerPixel, start.tilt + (p.y - start.y) * degreesPerPixel);
    } else if (mode === 'turn') {
      stage.style.cursor = 'grabbing';
      map.jumpTo({
        bearing: start.bearing + (p.x - start.x) * 0.4,
        pitch: Math.max(0, Math.min(MAX_PITCH, start.pitch - (p.y - start.y) * 0.35)),
      });
    }
  });

  const release = (event: PointerEvent): void => {
    fingers.delete(event.pointerId);
    if (fingers.size < 2) pinch = null;
    if (event.pointerId !== pointerId || mode === 'idle') return;
    const was = mode;
    const p = local(event);
    mode = 'idle';
    pointerId = -1;
    stage.style.cursor = '';
    if (event.type === 'pointercancel') return;
    if (was === 'time') {
      pickAt(p, true);
    } else if (!moved && applied === 'orbit') {
      // A tap on the ground. Above the horizon there is no ground to tap: there a point
      // does not come back to where it was pressed.
      const at = map.unproject([p.x, p.y]);
      const back = map.project(at);
      if (Math.hypot(back.x - p.x, back.y - p.y) < 2 && Math.abs(at.lat) < 85) tap({ lat: at.lat, lng: at.lng });
    }
  };
  stage.addEventListener('pointerup', release);
  stage.addEventListener('pointercancel', release);

  stage.addEventListener('keydown', (event) => {
    const turn: Record<string, [number, number]> = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, 4], ArrowDown: [0, -4] };
    const zoom: Record<string, number> = { '+': 1, '=': 1, '-': -1, _: -1 };
    if (!turn[event.key] && !zoom[event.key]) return;
    event.preventDefault();
    touched();
    // Each press moves at once, with no glide: a held key repeats faster than a glide could finish.
    if (applied === 'eye') {
      following = false;
      if (turn[event.key]) setLook(look.yaw + turn[event.key][0] * 0.6, look.tilt + turn[event.key][1]);
      else setLook(look.yaw, look.tilt, look.fov - zoom[event.key] * 6);
    } else if (turn[event.key]) {
      map.stop();
      map.jumpTo({
        bearing: map.getBearing() + turn[event.key][0],
        pitch: Math.max(0, Math.min(MAX_PITCH, map.getPitch() + turn[event.key][1])),
      });
    } else {
      map.stop();
      map.jumpTo({ zoom: map.getZoom() + zoom[event.key] * 0.5 });
    }
  });
  stage.addEventListener(
    'wheel',
    (event) => {
      if (applied !== 'eye') return;
      event.preventDefault();
      touched();
      setLook(look.yaw, look.tilt, look.fov * Math.exp(event.deltaY * 0.0012));
    },
    { passive: false },
  );
  map.on('zoomstart', (event) => {
    if ((event as { originalEvent?: Event }).originalEvent) touched();
  });

  /** With a place shown, one finger turns the scene; with none, it moves the map to find one. */
  function setGestures(): void {
    if (data) map.dragPan.disable();
    else map.dragPan.enable();
    root.classList.toggle('scene--placed', data !== null);
    syncMode();
  }
  setGestures();

  function sizeCanvas(): void {
    const box = root.getBoundingClientRect();
    width = box.width;
    height = box.height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
  }

  // Handles for checking the scene by hand or from a test browser; not present in the built site.
  if (import.meta.env.DEV) {
    Object.assign(window, { sunSideScene: map, sunSideSceneSun: () => sunAt });
  }

  return {
    setData(next, fly) {
      data = next;
      setGestures();
      if (next && applied === 'eye') {
        aimEye();
      } else if (next && fly) {
        // Keep the person's own zoom and angle if they are already looking at a place from close by.
        const close = orbitSettled && map.getZoom() >= 12;
        const camera = {
          center: [next.place.lng, next.place.lat] as [number, number],
          zoom: close ? map.getZoom() : PLACE_ZOOM,
          pitch: close && map.getPitch() >= 20 ? map.getPitch() : START_PITCH,
          bearing: close ? map.getBearing() : START_BEARING,
        };
        // Flying across the country loads every tile on the way; a short hop is worth showing.
        const far = Math.abs(map.getCenter().lat - next.place.lat) + Math.abs(map.getCenter().lng - next.place.lng) > 0.3;
        if (!close || far || reducedMotion() || width === 0) map.jumpTo(camera);
        else map.easeTo({ ...camera, duration: 700 });
        orbitSettled = true;
      }
      map.triggerRepaint();
    },

    setNow(next) {
      now = next;
      light();
      if (applied === 'eye' && next && (following || facePending)) {
        facePending = false;
        faceSun();
        aimEye();
      }
      map.triggerRepaint();
    },

    setMode(mode) {
      wanted = mode;
      syncMode();
      map.triggerRepaint();
    },

    follow(on) {
      following = on;
      if (on && applied === 'eye') {
        faceSun();
        aimEye();
      }
    },

    resize() {
      sizeCanvas();
      map.resize();
      // The camera's distance from what it looks at depends on the height of the view.
      if (applied === 'eye') aimEye();
      map.triggerRepaint();
    },

    onPickTime(handler) {
      pickTime = handler;
    },

    onTap(handler) {
      tap = handler;
    },

    onTouched(handler) {
      touched = handler;
    },
  };
}
