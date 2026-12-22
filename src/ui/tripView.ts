import { distanceM } from '../core/geo.ts';
import { analyseSunSide, type SunRun, type SunSideResult } from '../core/sunSide.ts';
import { addDays, formatDay, formatDuration, formatTime, istDate, istParts } from '../core/time.ts';
import { planRoute } from '../routes/index.ts';
import { timeRoute } from '../routes/timing.ts';
import { MODES, modeInfo, type Mode, type ModeInfo, type TimedRoute } from '../routes/types.ts';
import { activeTab, byId, esc, isNarrow } from './dom.ts';
import { SIDE_COLOURS, type MapView } from './map.ts';
import { createPlaceInput } from './placeInput.ts';
import { seatDiagram } from './seatDiagram.ts';
import { setQuery, shareLink, tripQuery, type TripState } from './share.ts';

export interface TripView {
  /** Works out the answer for what is in the form. */
  run(): Promise<void>;
  /** True when the form has enough to work out an answer. */
  ready(): boolean;
  /** Puts this tab's state in the address bar. */
  syncUrl(): void;
}

const MAX_TRIP_MS = 72 * 3_600_000;

const SIDE_TEXT: Record<SunRun['side'], string> = {
  left: 'Sun on the left',
  right: 'Sun on the right',
  none: 'Sun down',
};

export function initTrip(map: MapView, initial: Partial<TripState>): TripView {
  const form = byId<HTMLFormElement>('trip-form');
  const dateInput = byId<HTMLInputElement>('trip-date');
  const depInput = byId<HTMLInputElement>('trip-dep');
  const arrInput = byId<HTMLInputElement>('trip-arr');
  const arrDaySelect = byId<HTMLSelectElement>('trip-arr-day');
  const arrDayWrap = byId('arr-day-wrap');
  const viaWrap = byId('via-wrap');
  const viaToggle = byId<HTMLButtonElement>('via-toggle');
  const errorBox = byId('trip-error');
  const submit = byId<HTMLButtonElement>('trip-submit');
  const resultBox = byId('trip-result');
  const legend = byId('map-legend');

  let mode: Mode = initial.mode ?? 'bus';
  /** The arrival day was set by the form, not the person, so the form may change it again. */
  let arrDayAuto = true;
  let request: AbortController | null = null;
  /** The form as it was when the answer on screen was worked out. */
  let answered: TripState | null = null;

  // --- transport ---------------------------------------------------------
  const modeRow = byId('mode-row');
  modeRow.innerHTML = MODES.map(
    (m) => `
      <label class="chip">
        <input type="radio" name="mode" value="${m.id}" ${m.id === mode ? 'checked' : ''} />
        <span>${esc(m.label)}</span>
      </label>`,
  ).join('');

  const stationsFirst = (): boolean => modeInfo(mode).stations;

  // --- places ------------------------------------------------------------
  const changed = (): void => {
    showError(null);
    markStale();
  };
  const from = createPlaceInput({ id: 'trip-from', label: 'From', placeholder: 'Station, stop or area', stationsFirst, onChange: changed });
  const to = createPlaceInput({ id: 'trip-to', label: 'To', placeholder: 'Station, stop or area', stationsFirst, onChange: changed });
  const via = createPlaceInput({ id: 'trip-via', label: 'On the way', placeholder: 'A station the train passes', stationsFirst, onChange: changed });
  byId('from-slot').append(from.root);
  byId('to-slot').append(to.root);
  byId('via-slot').append(via.root);

  const showVia = (show: boolean): void => {
    viaWrap.hidden = !show;
    viaToggle.textContent = show ? 'Remove the station on the way' : 'Add a station on the way';
    if (!show) via.set(null);
  };

  const applyMode = (): void => {
    const onTrack = modeInfo(mode).stations;
    viaToggle.hidden = !onTrack;
    if (!onTrack) showVia(false);
    byId('arr-hint').textContent = modeInfo(mode).router === 'road' ? 'optional' : 'if you know it';
    // On a phone the transports scroll sideways; keep the chosen one in view.
    const chip = modeRow.querySelector<HTMLElement>('input:checked')?.parentElement;
    if (chip) {
      const row = modeRow.getBoundingClientRect();
      const box = chip.getBoundingClientRect();
      if (box.left < row.left || box.right > row.right) {
        modeRow.scrollLeft += box.left - row.left - (row.width - box.width) / 2;
      }
    }
  };

  modeRow.addEventListener('change', (event) => {
    mode = (event.target as HTMLInputElement).value as Mode;
    applyMode();
    changed();
  });

  viaToggle.addEventListener('click', () => {
    showVia(Boolean(viaWrap.hidden));
    if (!viaWrap.hidden) via.focus();
    changed();
  });

  byId('swap').addEventListener('click', () => {
    const a = from.get();
    from.set(to.get());
    to.set(a);
    changed();
  });

  // --- times -------------------------------------------------------------
  const syncArrDay = (): void => {
    arrDayWrap.hidden = arrInput.value === '';
    if (arrInput.value === '' || depInput.value === '') return;
    const overnight = arrInput.value <= depInput.value;
    if (overnight && arrDaySelect.value === '0') {
      arrDaySelect.value = '1';
      arrDayAuto = true;
    } else if (!overnight && arrDayAuto) {
      arrDaySelect.value = '0';
    }
  };

  for (const input of [dateInput, depInput, arrInput]) {
    input.addEventListener('change', () => {
      syncArrDay();
      changed();
    });
  }
  arrDaySelect.addEventListener('change', () => {
    arrDayAuto = false;
    changed();
  });

  // --- starting values ---------------------------------------------------
  const now = istParts(new Date(Math.ceil(Date.now() / 900_000) * 900_000));
  dateInput.value = initial.date ?? now.date;
  depInput.value = initial.dep ?? now.time;
  arrInput.value = initial.arr ?? '';
  if (initial.arrDay) {
    arrDaySelect.value = String(initial.arrDay);
    // "Next day" on an overnight trip only says what the times already imply, so the form may still change it.
    arrDayAuto = initial.arrDay === 1 && arrInput.value !== '' && arrInput.value <= depInput.value;
  }
  from.set(initial.from ?? null);
  to.set(initial.to ?? null);
  showVia(Boolean(initial.via));
  via.set(initial.via ?? null);
  applyMode();
  syncArrDay();

  // --- helpers -----------------------------------------------------------
  function showError(message: string | null): void {
    errorBox.hidden = message === null;
    errorBox.textContent = message ?? '';
  }

  function state(): TripState {
    return {
      mode,
      from: from.get(),
      to: to.get(),
      via: viaWrap.hidden ? null : via.get(),
      date: dateInput.value,
      dep: depInput.value,
      arr: arrInput.value,
      arrDay: arrInput.value ? Number(arrDaySelect.value) : 0,
    };
  }

  function markStale(): void {
    if (!answered) return;
    const same = tripQuery(state()) === tripQuery(answered);
    resultBox.classList.toggle('stale', !same);
    byId('map-legend').classList.toggle('stale', !same);
  }

  /** The first thing wrong with the form, or null when it can be worked out. */
  function problem(s: TripState): string | null {
    if (!s.from) return from.hasLooseText() ? 'Pick the “From” place from the list.' : 'Where does the trip start?';
    if (!s.to) return to.hasLooseText() ? 'Pick the “To” place from the list.' : 'Where does the trip end?';
    if (!viaWrap.hidden && via.hasLooseText()) return 'Pick the station on the way from the list, or remove it.';
    if (distanceM(s.from, s.to) < 100) return '“From” and “To” are the same place.';
    if (!s.date) return 'Pick the date of the trip.';
    if (!s.dep) return 'When does it leave?';
    if (s.arr) {
      const length = istDate(addDays(s.date, s.arrDay), s.arr).getTime() - istDate(s.date, s.dep).getTime();
      if (length <= 0) return 'It arrives before it leaves. Check the times and the arrival day.';
      if (length > MAX_TRIP_MS) return 'That trip is longer than 3 days. Check the arrival day.';
    }
    return null;
  }

  async function run(): Promise<void> {
    const s = state();
    const wrong = problem(s);
    if (wrong) {
      showError(wrong);
      return;
    }
    showError(null);

    request?.abort();
    request = new AbortController();
    const mine = request;
    const info = modeInfo(s.mode);
    const stops = [s.from!, ...(s.via ? [s.via] : []), s.to!];

    submit.disabled = true;
    submit.textContent = info.router === 'road' ? 'Finding the road…' : info.router === 'line' ? 'Working it out…' : 'Finding the track…';
    try {
      const raw = await planRoute(info, stops, mine.signal);
      if (mine.signal.aborted) return;
      const depart = istDate(s.date, s.dep);
      const arrive = s.arr ? istDate(addDays(s.date, s.arrDay), s.arr) : null;
      const route = timeRoute(raw, depart, arrive, info);
      const sun = analyseSunSide(route.points);

      answered = s;
      resultBox.innerHTML = resultHtml(s, info, route, sun);
      // The form may have changed while the route was on its way.
      markStale();
      map.showTrip(route, sun.runs, stops);
      showLegend(route, sun);
      if (activeTab() === 'trip') {
        setQuery(tripQuery(s));
        if (isNarrow()) resultBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (err) {
      if (mine.signal.aborted) return;
      console.error(err);
      showError('Something went wrong working that out. Check your connection and try again.');
    } finally {
      if (request === mine) {
        submit.disabled = false;
        submit.textContent = 'Which side?';
      }
    }
  }

  function showLegend(route: TimedRoute, sun: SunSideResult): void {
    const sides = (['left', 'right', 'none'] as const).filter((side) => sun.runs.some((run) => run.side === side));
    legend.innerHTML =
      sides.map((side) => `<li><i style="background:${SIDE_COLOURS[side]}"></i>${SIDE_TEXT[side]}</li>`).join('') +
      (route.approximate ? '<li><i class="dotted"></i>Straight line, approximate</li>' : '');
    legend.hidden = false;
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void run();
  });

  resultBox.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    if (target.closest('[data-action="share"]') && answered) {
      const head = resultBox.querySelector('.answer-head')?.textContent?.trim() ?? '';
      void shareLink('Sun-side', `${answered.from!.name} to ${answered.to!.name}: ${head}`);
    }
    if (target.closest('[data-action="retry"]')) void run();
  });

  return {
    run,
    ready: () => problem(state()) === null,
    syncUrl: () => setQuery(answered ? tripQuery(answered) : ''),
  };
}

// --- the answer ------------------------------------------------------------

function headline(sun: SunSideResult, info: ModeInfo): { head: string; stat: string; why: string } {
  if (sun.recommendation === 'either') {
    const share = sun.leftShare === null ? null : Math.round(sun.leftShare * 100);
    const why =
      sun.reason === 'night'
        ? sun.daylightMs === 0
          ? 'The sun is down for the whole trip.'
          : 'The sun is down for almost all of the trip.'
        : sun.reason === 'balanced'
          ? `Both sides get about the same sun: ${share}% on the left, ${100 - share!}% on the right.`
          : 'The sun stays mostly ahead, behind or overhead, so neither side gets much of it through the window.';
    return { head: 'Either side is fine', stat: '', why };
  }

  const sunny = sun.sunnySide!;
  const shady = sun.recommendation;
  const partDay = sun.daylightMs < 0.9 * sun.tripMs ? ` The sun is up for ${formatDuration(sun.daylightMs)} of the trip.` : '';

  if (info.sidewaysSeats) {
    return {
      head: `The sun comes from the <strong>${sunny}</strong>`,
      stat: `<span class="pct">${sun.shadePct}%</span> of the sun from the side`,
      why: `${info.label} seats face sideways. On the ${sunny}-hand seats the sun is behind you; on the ${shady}-hand seats it is in your face.${partDay}`,
    };
  }
  return {
    head: `Sit on the <strong>${shady}</strong>`,
    stat: `<span class="pct">${sun.shadePct}%</span> shade`,
    why: `The sun is on the ${sunny} for most of the trip, so the ${shady} side stays cooler.${partDay}`,
  };
}

function timeline(route: TimedRoute, sun: SunSideResult): string {
  if (sun.tripMs <= 0) return '';
  const start = route.depart.getTime();
  const bars = sun.runs
    .map((run) => {
      const x = ((run.startT - start) / sun.tripMs) * 100;
      const w = ((run.endT - run.startT) / sun.tripMs) * 100;
      return `<rect x="${x.toFixed(3)}" width="${(w + 0.05).toFixed(3)}" height="10" fill="${SIDE_COLOURS[run.side]}"/>`;
    })
    .join('');

  const totals: Record<SunRun['side'], number> = { left: 0, right: 0, none: 0 };
  for (const run of sun.runs) totals[run.side] += run.endT - run.startT;
  const key = (['left', 'right', 'none'] as const)
    .filter((side) => totals[side] >= 30_000)
    .map((side) => `<li><i style="background:${SIDE_COLOURS[side]}"></i>${SIDE_TEXT[side]} <b>${formatDuration(totals[side])}</b></li>`)
    .join('');

  return `
    <div class="timeline">
      <svg viewBox="0 0 100 10" preserveAspectRatio="none" role="img" aria-label="The trip over time, coloured by the side the sun is on">${bars}</svg>
      <div class="timeline-ends"><span>${formatTime(route.depart)}</span><span>${formatTime(route.arrive)}</span></div>
      <ul class="key">${key}</ul>
    </div>`;
}

function notes(s: TripState, info: ModeInfo, route: TimedRoute, sun: SunSideResult): string {
  const items: string[] = [];
  const onTrack = info.stations;

  if (route.fallback === 'mode') {
    items.push(`A ${info.label.toLowerCase()} is drawn as a straight line between the two places, so treat this as approximate.`);
  } else if (route.fallback === 'no-route') {
    items.push(
      onTrack
        ? 'No track route was found between these two places, so this uses a straight line and is approximate. Picking stations from the list, or adding a station on the way, can help.'
        : 'No road route was found between these two places, so this uses a straight line and is approximate.',
    );
  } else if (route.fallback === 'server') {
    items.push(
      'The routing server did not answer, so this uses a straight line and is approximate. <button type="button" class="link" data-action="retry">Try again</button>',
    );
  }

  if (route.arrivalEstimated) {
    items.push(`No arrival time given, so ${formatTime(route.arrive)} is an estimate. Enter the real one for a better answer.`);
  }
  if (info.router === 'rail' && !route.approximate) {
    items.push('Some trains reverse at a station on the way. After that, left and right swap.');
    if (!s.via) items.push('If the line on the map is not the one your train takes, add a station on the way.');
  }
  if (info.router === 'metro' && !route.approximate) {
    items.push('Underground stretches are not detected. The sun does not reach you there.');
  }
  if (sun.recommendation !== 'either' && !info.sidewaysSeats) {
    items.push(`${sun.shadePct}% shade: of the sun that comes in from the side, ${sun.shadePct}% lands on the other side.`);
  }
  return items.length ? `<ul class="notes">${items.map((item) => `<li>${item}</li>`).join('')}</ul>` : '';
}

function resultHtml(s: TripState, info: ModeInfo, route: TimedRoute, sun: SunSideResult): string {
  const { head, stat, why } = headline(sun, info);
  const clear = sun.recommendation !== 'either';
  const km = route.distanceM / 1000;
  const overnight = istParts(route.arrive).date !== s.date ? ` (${formatDay(istParts(route.arrive).date)})` : '';

  return `
    <article class="answer ${clear ? `answer--${sun.recommendation}` : 'answer--either'}">
      <p class="kicker">${esc(s.from!.name)} to ${esc(s.to!.name)} · ${esc(info.label)} · ${formatDay(s.date)}</p>
      <h2 class="answer-head">${head}</h2>
      ${stat ? `<p class="answer-stat">${stat}</p>` : ''}
      <p class="answer-why">${why}</p>
      ${seatDiagram({
        sunnySide: clear ? sun.sunnySide : null,
        sitSide: clear && !info.sidewaysSeats ? (sun.recommendation as 'left' | 'right') : null,
        sideways: info.sidewaysSeats,
      })}
      ${timeline(route, sun)}
      <dl class="facts">
        <div><dt>Distance</dt><dd>${km >= 20 ? Math.round(km) : km.toFixed(1)} km${route.approximate ? ' in a straight line' : ''}</dd></div>
        <div><dt>Trip</dt><dd>${formatDuration(sun.tripMs)}</dd></div>
        <div><dt>Arrives</dt><dd>${formatTime(route.arrive)}${overnight}${route.arrivalEstimated ? ' (estimate)' : ''}</dd></div>
        <div><dt>Sun up for</dt><dd>${formatDuration(sun.daylightMs)}</dd></div>
      </dl>
      ${notes(s, info, route, sun)}
      <button type="button" class="secondary" data-action="share">Share this answer</button>
    </article>`;
}
