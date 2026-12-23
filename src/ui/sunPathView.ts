import { compass, compassWords, type LatLng } from '../core/geo.ts';
import { shadowOf, sunAt, sunDayPath, type DayPath, type SkySample } from '../core/sunPath.ts';
import { dayDiff, formatDay, formatDuration, formatMinutes, istParts } from '../core/time.ts';
import { placeAt } from '../places/photon.ts';
import type { Place } from '../routes/types.ts';
import { activeTab, byId, esc, isNarrow } from './dom.ts';
import type { MapView } from './map.ts';
import { createPlaceInput } from './placeInput.ts';
import { setQuery, shareLink, sunQuery, type SunState, type SunView } from './share.ts';
import { dialNowSvg, dialSvg } from './sunDial.ts';
import { createSunScene, type SceneData, type SunScene } from './sunScene.ts';

export interface SunPathView {
  /** Puts this tab's state in the address bar. */
  syncUrl(): void;
  /** Stops anything that moves by itself, for when the tab is left. */
  pause(): void;
  /** Redraws the dial, for when the tab is shown or the window changes size. */
  redraw(): void;
}

const PIN_NAME = 'Dropped pin';

const ARCS = `The orange arc is the sun's path across the sky on this day. The faint arcs are the longest and shortest days of the year.`;

/** What the picture shows, for each way of looking at it. */
const VIEW_NOTES: Record<SunView, string> = {
  '3d': `<li>${ARCS}</li>
        <li>The pole in the middle stands where you are; its shadow falls the way yours would.</li>`,
  eye: `<li>You are standing at the place, looking out. ${ARCS}</li>
        <li>Buildings are drawn see-through so the sky shows behind them. Trees and hills are not drawn.</li>`,
  map: `<li>On the map, the orange curve is the sun's path on this day. Towards the rim it is low; towards the middle it is high.</li>`,
};

const EMPTY_HINT = 'Tap the map to choose a place.';

const VIEW_HINTS: Record<SunView, string> = {
  '3d': 'Drag to turn. Drag the sun to change the time.',
  eye: 'Drag to look around. Drag the sun to change the time.',
  map: '',
};

/** Playing the day runs one hour of it each second. */
const PLAY_MINUTES_PER_SECOND = 60;
/** Playing starts a little before sunrise and ends a little after sunset. */
const PLAY_MARGIN_MIN = 40;

/**
 * The longest and shortest days of the year, to set today's path against. All of India is north
 * of the equator, so June is the high path and December the low one. A day too close to today's
 * would only sit on top of it.
 */
function seasonPaths(date: string, at: LatLng): SceneData['seasons'] {
  const year = date.slice(0, 4);
  return [
    { label: '21 Jun', day: `${year}-06-21` },
    { label: '21 Dec', day: `${year}-12-21` },
  ]
    .filter(({ day }) => Math.abs(dayDiff(day, date)) > 12)
    .map(({ label, day }) => ({ label, path: sunDayPath(day, at.lat, at.lng) }));
}

/** Narrow screens get a smaller dial, leaving room for the rise and set labels either side of it. */
const dialSize = (): number => (isNarrow() ? Math.max(200, Math.min(300, window.innerWidth - 124)) : 320);

/** "south-west (224°)" */
const direction = (azimuth: number): string => `${compassWords(azimuth)} (${Math.round(azimuth)}°)`;

function shadowText(now: SkySample): string {
  const shadow = shadowOf(now);
  if (!shadow) return '';
  const towards = compassWords(shadow.direction);
  if (shadow.lengthRatio > 12) return `Shadows fall towards the ${towards} and are very long.`;
  if (shadow.lengthRatio < 0.12) return 'The sun is almost overhead, so there is hardly any shadow.';
  const times = shadow.lengthRatio >= 9.95 ? Math.round(shadow.lengthRatio) : shadow.lengthRatio.toFixed(1);
  return `Shadows fall towards the ${towards} and are ${times} times as long as whatever casts them.`;
}

function readoutHtml(place: Place, path: DayPath, now: SkySample, view: SunView): string {
  const up = now.altitude > 0;
  const main = up
    ? `At <strong>${formatMinutes(Math.round(now.minutes))}</strong> the sun is in the <strong>${direction(now.azimuth)}</strong>, <strong>${Math.round(now.altitude)}°</strong> above the horizon.`
    : `At <strong>${formatMinutes(Math.round(now.minutes))}</strong> the sun is <strong>below the horizon</strong>.`;

  let next = '';
  if (!up && path.rise && now.minutes < path.rise.minutes) next = `It rises at ${formatMinutes(path.rise.minutes)}.`;
  else if (!up && path.set && now.minutes > path.set.minutes) next = `It set at ${formatMinutes(path.set.minutes)}.`;

  const fact = (term: string, value: string): string => `<div><dt>${term}</dt><dd>${value}</dd></div>`;
  const facts = [
    path.rise ? fact('Sunrise', `${formatMinutes(path.rise.minutes)} · ${compass(path.rise.azimuth)} ${Math.round(path.rise.azimuth)}°`) : '',
    fact('Highest', `${formatMinutes(path.peak.minutes)} · ${Math.round(path.peak.altitude)}° up`),
    path.set ? fact('Sunset', `${formatMinutes(path.set.minutes)} · ${compass(path.set.azimuth)} ${Math.round(path.set.azimuth)}°`) : '',
    path.rise && path.set ? fact('Daylight', formatDuration((path.set.minutes - path.rise.minutes) * 60_000)) : '',
  ].join('');

  return `
    <article class="answer answer--sun">
      <p class="kicker">${esc(place.name)} · ${formatDay(path.date)}</p>
      <p class="readout-main">${main}</p>
      <p class="answer-why">${up ? shadowText(now) : next}</p>
      <dl class="facts">${facts}</dl>
      <ul class="notes">
        ${VIEW_NOTES[view]}
        <li>This assumes a clear, flat horizon. Hills and buildings are ignored.</li>
      </ul>
      <button type="button" class="secondary" data-action="share">Share this view</button>
    </article>`;
}

export function initSunPath(map: MapView, initial: Partial<SunState>): SunPathView {
  const dateInput = byId<HTMLInputElement>('sun-date');
  const slider = byId<HTMLInputElement>('sun-time');
  const timeOut = byId<HTMLOutputElement>('sun-time-out');
  const readout = byId('sun-readout');
  const errorBox = byId('sun-error');
  const locate = byId<HTMLButtonElement>('sun-locate');
  const mapWrap = byId('scene').parentElement as HTMLElement;
  const viewToggle = byId('sun-view');
  const playButton = byId<HTMLButtonElement>('sun-play');
  const playLabel = byId('sun-play-label');
  const hint = byId('scene-hint');

  const today = istParts(new Date());
  let at: Place | null = initial.at ?? null;
  let path: DayPath | null = null;
  let lookup: AbortController | null = null;
  let view: SunView = initial.view ?? '3d';
  let scene: SunScene | null = null;
  /** The place the 3D camera last went to, so a change of day or time does not move it. */
  let sceneAt: Place | null = null;
  let playing = 0;

  dateInput.value = initial.date ?? today.date;
  /** Minutes since midnight. The slider moves in steps of five; playing the day moves smoothly between them. */
  let clock = initial.minutes ?? Math.round(today.minutes / 5) * 5;
  slider.value = String(clock);

  const minutes = (): number => clock;
  const state = (): SunState => ({ at, view, date: dateInput.value || today.date, minutes: Math.round(clock) });
  const syncUrl = (): void => {
    // A location or name lookup can answer after the person has gone back to the trip tab.
    if (activeTab() === 'sun') setQuery(sunQuery(state()));
  };

  const showError = (message: string | null): void => {
    errorBox.hidden = message === null;
    errorBox.textContent = message ?? '';
  };

  const search = createPlaceInput({
    id: 'sun-place',
    label: 'Place',
    placeholder: 'Your home, a park, a station…',
    stationsFirst: () => false,
    onChange: (place) => {
      // Typing over a pin's name: its name lookup must not write over what is being typed.
      lookup?.abort();
      if (!place) return;
      setPlace(place, 16);
    },
  });
  byId('sun-place-slot').append(search.root);
  if (at) search.set(at);

  /** The 3D scene, built the first time it is needed. Where it cannot be drawn, the flat map takes over. */
  function ensureScene(): SunScene | null {
    if (scene || view === 'map') return scene;
    scene = createSunScene(byId('scene'));
    if (!scene) {
      view = 'map';
      viewToggle.hidden = true;
      showView();
      return null;
    }
    scene.onTap((point) => setPoint(point, null, PIN_NAME));
    scene.onPickTime((picked, done) => {
      stopPlaying();
      setClock(picked);
      if (done) syncUrl();
    });
    scene.onTouched(() => hint.classList.add('scene-hint--done'));
    return scene;
  }

  /** Shows the chosen view. The page's styles do the hiding, from these two attributes. */
  function showView(): void {
    mapWrap.dataset.view = view === 'map' ? 'map' : 'scene';
    for (const button of viewToggle.querySelectorAll<HTMLButtonElement>('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.view === view));
    }
    syncHint();
  }

  /** The line over the scene says what to do next: choose a place, then how to move around this view. */
  function syncHint(): void {
    if (view === 'map') return;
    const text = at ? VIEW_HINTS[view] : EMPTY_HINT;
    if (hint.textContent === text) return;
    // A new way of looking has new gestures: say so once more.
    hint.textContent = text;
    hint.classList.remove('scene-hint--done');
  }

  function setClock(next: number): void {
    clock = Math.max(0, Math.min(1435, next));
    slider.value = String(Math.round(clock / 5) * 5);
    drawNow();
  }

  /** Moves only the sun, its ray and the shadow: cheap enough to follow the slider. */
  function drawNow(): void {
    timeOut.textContent = formatMinutes(Math.round(minutes()));
    if (!at || !path) return;
    const now = sunAt(path.date, minutes(), at.lat, at.lng);
    const group = map.dialElement()?.querySelector('.dial-now');
    if (group) group.innerHTML = dialNowSvg(now, dialSize());
    scene?.setNow(now);
    readout.innerHTML = readoutHtml(at, path, now, view);
  }

  function draw(): void {
    timeOut.textContent = formatMinutes(Math.round(minutes()));
    const onStage = activeTab() === 'sun' && view !== 'map';
    const stage = onStage ? ensureScene() : scene;
    if (onStage && stage) {
      stage.resize();
      stage.setMode(view === 'eye' ? 'eye' : 'orbit');
    }
    playButton.disabled = !at;
    syncHint();
    if (!at) {
      stage?.setData(null, false);
      readout.innerHTML = '<p class="empty">Tap the map, search for a place or use your location to see the sun’s path there.</p>';
      return;
    }
    const date = dateInput.value || today.date;
    path = sunDayPath(date, at.lat, at.lng);
    map.showDial(at, dialSvg(path, dialSize()), dialSize());
    if (stage) {
      const moved = sceneAt === null || sceneAt.lat !== at.lat || sceneAt.lng !== at.lng;
      stage.setData({ place: at, path, seasons: seasonPaths(date, at) }, moved);
      sceneAt = at;
    }
    drawNow();
  }

  // --- playing the day --------------------------------------------------------
  function stopPlaying(): void {
    if (!playing) return;
    cancelAnimationFrame(playing);
    playing = 0;
    playButton.setAttribute('aria-pressed', 'false');
    playLabel.textContent = 'Play the day';
    scene?.follow(false);
    readout.setAttribute('aria-live', 'polite');
    syncUrl();
  }

  function startPlaying(): void {
    if (!at || !path) return;
    const from = path.rise ? Math.max(0, path.rise.minutes - PLAY_MARGIN_MIN) : 0;
    const until = path.set ? Math.min(1435, path.set.minutes + PLAY_MARGIN_MIN) : 1435;
    if (clock < from || clock >= until - 1) clock = from;
    playButton.setAttribute('aria-pressed', 'true');
    playLabel.textContent = 'Pause';
    // The sentence under the map changes many times a second while this runs; read it out only when it stops.
    readout.setAttribute('aria-live', 'off');
    // Standing at the place, turn with the sun so it stays in view.
    scene?.follow(true);
    let last = performance.now();
    const step = (t: number): void => {
      const next = clock + ((t - last) / 1000) * PLAY_MINUTES_PER_SECOND;
      last = t;
      if (next >= until) {
        setClock(until);
        stopPlaying();
        return;
      }
      setClock(next);
      playing = requestAnimationFrame(step);
    };
    playing = requestAnimationFrame(step);
  }

  playButton.addEventListener('click', () => {
    hint.classList.add('scene-hint--done');
    if (playing) stopPlaying();
    else startPlaying();
  });

  viewToggle.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-view]');
    if (!button || button.dataset.view === view) return;
    stopPlaying();
    const next = button.dataset.view;
    view = next === 'map' || next === 'eye' ? next : '3d';
    showView();
    // The flat map was hidden behind the scene, or the scene had no size yet: let each measure itself.
    map.resized();
    if (view === 'map' && at) map.focus(at, 13);
    draw();
    syncUrl();
  });
  showView();

  function setPlace(place: Place, zoom: number | null): void {
    at = place;
    showError(null);
    if (zoom !== null) map.focus(place, zoom);
    draw();
    syncUrl();
  }

  /** A tapped point has no name yet: show it at once, then name it when the lookup answers. */
  function setPoint(point: LatLng, zoom: number | null, fallbackName: string): void {
    lookup?.abort();
    lookup = new AbortController();
    const mine = lookup;
    const pinned: Place = { ...point, name: fallbackName };
    search.set(pinned);
    setPlace(pinned, zoom);
    placeAt(point, mine.signal)
      .then((named) => {
        if (mine.signal.aborted || !named || at !== pinned) return;
        const better: Place = { ...pinned, name: fallbackName === PIN_NAME ? `Near ${named.name}` : named.name };
        search.set(better);
        setPlace(better, null);
      })
      .catch(() => {
        // The pin works without a name.
      });
  }

  map.onTap((point) => {
    // A dial over a map of the whole country says nothing; zoomed in, a tap should not move the map.
    map.ensureZoom(point, 11);
    setPoint(point, null, PIN_NAME);
  });

  locate.addEventListener('click', () => {
    if (!navigator.geolocation) {
      showError('This browser cannot share your location. Tap the map or search instead.');
      return;
    }
    locate.disabled = true;
    navigator.geolocation.getCurrentPosition(
      (position) => {
        locate.disabled = false;
        setPoint({ lat: position.coords.latitude, lng: position.coords.longitude }, 16, 'My location');
      },
      () => {
        locate.disabled = false;
        showError('Could not get your location. Tap the map or search instead.');
      },
      { enableHighAccuracy: false, timeout: 12_000, maximumAge: 300_000 },
    );
  });

  dateInput.addEventListener('change', () => {
    stopPlaying();
    draw();
    syncUrl();
  });

  slider.addEventListener('input', () => {
    stopPlaying();
    setClock(Number(slider.value));
  });
  slider.addEventListener('change', syncUrl);

  byId('sun-now').addEventListener('click', () => {
    stopPlaying();
    const now = istParts(new Date());
    dateInput.value = now.date;
    clock = Math.round(now.minutes / 5) * 5;
    slider.value = String(clock);
    draw();
    syncUrl();
  });

  readout.addEventListener('click', (event) => {
    if ((event.target as HTMLElement).closest('[data-action="share"]') && at) {
      void shareLink('Sun-side', `The sun's path at ${at.name} on ${formatDay(state().date)}`);
    }
  });

  draw();
  if (at) map.focus(at, 16);

  return { syncUrl, pause: stopPlaying, redraw: draw };
}
