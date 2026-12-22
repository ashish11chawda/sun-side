import { compass, compassWords, type LatLng } from '../core/geo.ts';
import { shadowOf, sunAt, sunDayPath, type DayPath, type SkySample } from '../core/sunPath.ts';
import { formatDay, formatDuration, formatMinutes, istParts } from '../core/time.ts';
import { placeAt } from '../places/photon.ts';
import type { Place } from '../routes/types.ts';
import { activeTab, byId, esc, isNarrow } from './dom.ts';
import type { MapView } from './map.ts';
import { createPlaceInput } from './placeInput.ts';
import { setQuery, shareLink, sunQuery, type SunState } from './share.ts';
import { dialNowSvg, dialSvg } from './sunDial.ts';

export interface SunPathView {
  /** Puts this tab's state in the address bar. */
  syncUrl(): void;
  /** Redraws the dial, for when the tab is shown or the window changes size. */
  redraw(): void;
}

const PIN_NAME = 'Dropped pin';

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

function readoutHtml(place: Place, path: DayPath, now: SkySample): string {
  const up = now.altitude > 0;
  const main = up
    ? `At <strong>${formatMinutes(now.minutes)}</strong> the sun is in the <strong>${direction(now.azimuth)}</strong>, <strong>${Math.round(now.altitude)}°</strong> above the horizon.`
    : `At <strong>${formatMinutes(now.minutes)}</strong> the sun is <strong>below the horizon</strong>.`;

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
        <li>On the map, the orange curve is the sun's path today. Towards the rim it is low; towards the middle it is high.</li>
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

  const today = istParts(new Date());
  let at: Place | null = initial.at ?? null;
  let path: DayPath | null = null;
  let lookup: AbortController | null = null;

  dateInput.value = initial.date ?? today.date;
  slider.value = String(initial.minutes ?? Math.round(today.minutes / 5) * 5);

  const minutes = (): number => Number(slider.value);
  const state = (): SunState => ({ at, date: dateInput.value || today.date, minutes: minutes() });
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

  /** Moves only the sun, its ray and the shadow: cheap enough to follow the slider. */
  function drawNow(): void {
    timeOut.textContent = formatMinutes(minutes());
    if (!at || !path) return;
    const now = sunAt(path.date, minutes(), at.lat, at.lng);
    const group = map.dialElement()?.querySelector('.dial-now');
    if (group) group.innerHTML = dialNowSvg(now, dialSize());
    readout.innerHTML = readoutHtml(at, path, now);
  }

  function draw(): void {
    timeOut.textContent = formatMinutes(minutes());
    if (!at) {
      readout.innerHTML = '<p class="empty">Tap the map, search for a place or use your location to see the sun’s path there.</p>';
      return;
    }
    path = sunDayPath(dateInput.value || today.date, at.lat, at.lng);
    map.showDial(at, dialSvg(path, dialSize()), dialSize());
    drawNow();
  }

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
    draw();
    syncUrl();
  });

  slider.addEventListener('input', drawNow);
  slider.addEventListener('change', syncUrl);

  byId('sun-now').addEventListener('click', () => {
    const now = istParts(new Date());
    dateInput.value = now.date;
    slider.value = String(Math.round(now.minutes / 5) * 5);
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

  return { syncUrl, redraw: draw };
}
