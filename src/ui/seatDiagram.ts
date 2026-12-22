import type { Side } from '../core/sunSide.ts';

interface DiagramOptions {
  /** The side the sun mostly comes from, or null when it does not matter. */
  sunnySide: Side | null;
  /** The side to sit on, or null when either is fine. */
  sitSide: Side | null;
  /** Benches along the walls, as in a metro. */
  sideways: boolean;
}

const BODY = { x: 80, y: 34, w: 100, h: 150 };
const SEAT = 17;
const ROWS = [58, 84, 110, 136, 160];

/** Top-down picture of the vehicle: front at the top, sun on one side, your seat on the other. */
export function seatDiagram({ sunnySide, sitSide, sideways }: DiagramOptions): string {
  const seatClass = (side: Side): string =>
    sunnySide === null ? 'seat' : side === sunnySide ? 'seat seat--sun' : 'seat seat--shade';

  const seats: string[] = [];
  if (sideways) {
    // One long bench down each wall, seats facing the aisle.
    for (const side of ['left', 'right'] as const) {
      const x = side === 'left' ? BODY.x + 6 : BODY.x + BODY.w - 6 - SEAT;
      for (const y of ROWS) seats.push(`<rect class="${seatClass(side)}" x="${x}" y="${y - 10}" width="${SEAT}" height="22" rx="4"/>`);
    }
  } else {
    // Pairs of forward-facing seats either side of the aisle.
    for (const side of ['left', 'right'] as const) {
      const xs = side === 'left' ? [BODY.x + 6, BODY.x + 6 + SEAT + 3] : [BODY.x + BODY.w - 6 - SEAT, BODY.x + BODY.w - 6 - 2 * SEAT - 3];
      for (const y of ROWS) for (const x of xs) seats.push(`<rect class="${seatClass(side)}" x="${x}" y="${y - 8}" width="${SEAT}" height="${SEAT}" rx="4"/>`);
    }
  }

  let sun = '';
  if (sunnySide) {
    const right = sunnySide === 'right';
    const cx = right ? 232 : 28;
    const wall = right ? BODY.x + BODY.w : BODY.x;
    const rays = [70, 100, 130, 160]
      .map((y) => `<line class="ray" x1="${cx + (right ? -20 : 20)}" y1="${90 + (y - 115) * 0.35}" x2="${wall + (right ? 5 : -5)}" y2="${y}"/>`)
      .join('');
    sun = `
      <rect class="glow" x="${right ? wall - 6 : wall - 2}" y="${BODY.y + 14}" width="8" height="${BODY.h - 28}" rx="4"/>
      ${rays}
      <circle class="sun" cx="${cx}" cy="86" r="15"/>`;
  }

  let you = '';
  if (sitSide) {
    const right = sitSide === 'right';
    // The window seat in the second row on the shady side.
    const x = right ? BODY.x + BODY.w - 6 - SEAT / 2 : BODY.x + 6 + SEAT / 2;
    const y = sideways ? ROWS[1] + 1 : ROWS[1] + 0.5;
    you = `<circle class="you" cx="${x}" cy="${y}" r="5.5"/>`;
  }

  const label = (side: Side): string => {
    // Centred well apart, so the two labels never run into each other.
    const x = side === 'left' ? BODY.x + 2 : BODY.x + BODY.w - 2;
    const note = sunnySide === null ? '' : side === sunnySide ? 'sun' : 'shade';
    return `<text class="side-label" x="${x}" y="206" text-anchor="middle">${side === 'left' ? 'Left' : 'Right'}${note ? ` · ${note}` : ''}</text>`;
  };

  const description = sunnySide
    ? `Vehicle seen from above, front at the top. The sun is on the ${sunnySide}.${sitSide ? ` Your seat is on the ${sitSide}.` : ''}`
    : 'Vehicle seen from above, front at the top. Neither side gets more sun.';

  return `
    <svg class="diagram" viewBox="0 0 260 214" role="img" aria-label="${description}">
      <path class="arrow" d="M130 6v20m0-20-6 7m6-7 6 7"/>
      <text class="arrow-label" x="142" y="20">travel</text>
      <rect class="body" x="${BODY.x}" y="${BODY.y}" width="${BODY.w}" height="${BODY.h}" rx="20"/>
      <rect class="screen" x="${BODY.x + 16}" y="${BODY.y + 5}" width="${BODY.w - 32}" height="7" rx="3.5"/>
      ${seats.join('')}
      ${sun}
      ${you}
      ${label('left')}
      ${label('right')}
    </svg>`;
}
