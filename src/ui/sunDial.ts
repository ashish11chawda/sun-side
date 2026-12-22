import { dialXY, shadowOf, type DayPath, type SkySample } from '../core/sunPath.ts';
import { formatMinutes } from '../core/time.ts';

/** Space around the horizon circle for the rise, set and hour labels. */
const MARGIN = 34;

const radiusFor = (size: number): number => size / 2 - MARGIN;

const f = (n: number): string => n.toFixed(1);

/** "7a", "12p", "3p" */
function hourLabel(minutes: number): string {
  const h = Math.round(minutes / 60) % 24;
  return `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? 'a' : 'p'}`;
}

/** A point pushed `by` pixels further from the centre. */
function pushOut(p: { x: number; y: number }, by: number): { x: number; y: number } {
  const r = Math.hypot(p.x, p.y);
  if (r < 1) return { x: 0, y: -by };
  return { x: p.x * (1 + by / r), y: p.y * (1 + by / r) };
}

function eventLabel(sample: SkySample, word: string, radius: number): string {
  const rim = dialXY(sample.azimuth, 0, radius);
  const at = pushOut(rim, 9);
  const anchor = at.x > 12 ? 'start' : at.x < -12 ? 'end' : 'middle';
  return `
    <line class="dial-event" x1="0" y1="0" x2="${f(rim.x)}" y2="${f(rim.y)}"/>
    <text class="dial-event-label" x="${f(at.x)}" y="${f(at.y + (at.y > 0 ? 11 : -3))}" text-anchor="${anchor}">${word} ${formatMinutes(sample.minutes)}</text>`;
}

/**
 * The day's path drawn as a dial around the place you stand: direction on the
 * map is direction in the sky, and the closer to the centre, the higher.
 * The moving parts go in the empty `dial-now` group.
 */
export function dialSvg(path: DayPath, size: number): string {
  const R = radiusFor(size);
  const half = size / 2;

  const compass = [
    ['N', 0],
    ['E', 90],
    ['S', 180],
    ['W', 270],
  ]
    .map(([letter, azimuth]) => {
      const p = dialXY(azimuth as number, 0, R - 11);
      return `<text class="dial-compass" x="${f(p.x)}" y="${f(p.y + 4)}" text-anchor="middle">${letter}</text>`;
    })
    .join('');

  const arcs = path.arcs
    .map((arc) => {
      const d = arc.map((s, i) => {
        const p = dialXY(s.azimuth, s.altitude, R);
        return `${i === 0 ? 'M' : 'L'}${f(p.x)} ${f(p.y)}`;
      });
      return `<path class="dial-path-casing" d="${d.join('')}"/><path class="dial-path" d="${d.join('')}"/>`;
    })
    .join('');

  // Label every hour when there is room, every second or third when the marks sit close together.
  const marks = path.hours.map((s) => ({ s, p: dialXY(s.azimuth, s.altitude, R) }));
  let widest = 0;
  for (let i = 1; i < marks.length; i++) {
    widest = Math.max(widest, Math.hypot(marks[i].p.x - marks[i - 1].p.x, marks[i].p.y - marks[i - 1].p.y));
  }
  const every = widest >= 26 ? 1 : widest >= 13 ? 2 : 3;

  const hours = marks
    .map(({ s, p }) => {
      const hour = Math.round(s.minutes / 60);
      // An hour mark right next to sunrise or sunset would sit under that label.
      const crowded =
        (path.rise !== null && Math.abs(s.minutes - path.rise.minutes) < 45) ||
        (path.set !== null && Math.abs(s.minutes - path.set.minutes) < 45);
      const at = pushOut(p, 13);
      const labelled = hour % every === 0 && !crowded;
      const text = labelled ? `<text class="dial-hour-label" x="${f(at.x)}" y="${f(at.y + 4)}" text-anchor="middle">${hourLabel(s.minutes)}</text>` : '';
      return `<circle class="dial-hour" cx="${f(p.x)}" cy="${f(p.y)}" r="${labelled ? 3.2 : 2.2}"/>${text}`;
    })
    .join('');

  return `
    <svg class="dial" width="${size}" height="${size}" viewBox="${-half} ${-half} ${size} ${size}" aria-hidden="true">
      <circle class="dial-disc" r="${f(R)}"/>
      <circle class="dial-ring" r="${f((R * 2) / 3)}"/>
      <circle class="dial-ring" r="${f(R / 3)}"/>
      ${compass}
      ${path.rise ? eventLabel(path.rise, 'Rise', R) : ''}
      ${path.set ? eventLabel(path.set, 'Set', R) : ''}
      ${arcs}
      ${hours}
      <g class="dial-now"></g>
      <circle class="dial-centre" r="4.5"/>
    </svg>`;
}

/** The moving parts: the sun at the chosen time, the line towards it and the shadow away from it. */
export function dialNowSvg(now: SkySample, size: number): string {
  const R = radiusFor(size);
  const shadow = shadowOf(now);
  if (!shadow) return '';

  const sun = dialXY(now.azimuth, now.altitude, R);
  const rim = dialXY(now.azimuth, 0, R);
  // The shadow of a pole a quarter of the dial tall, cut off at the rim.
  const length = Math.min(R, R * 0.25 * shadow.lengthRatio);
  const tip = dialXY(shadow.direction, 0, length);

  return `
    <line class="dial-shadow" x1="0" y1="0" x2="${f(tip.x)}" y2="${f(tip.y)}"/>
    <line class="dial-ray" x1="0" y1="0" x2="${f(rim.x)}" y2="${f(rim.y)}"/>
    <circle class="dial-sun-halo" cx="${f(sun.x)}" cy="${f(sun.y)}" r="15"/>
    <circle class="dial-sun" cx="${f(sun.x)}" cy="${f(sun.y)}" r="8.5"/>`;
}
