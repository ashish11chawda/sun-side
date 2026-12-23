import './style.css';
import { byId, type Tab } from './ui/dom.ts';
import { createMap } from './ui/map.ts';
import { readUrl } from './ui/share.ts';
import { initSunPath } from './ui/sunPathView.ts';
import { initTrip } from './ui/tripView.ts';

const app = byId('app');
const start = readUrl(location.search);

const map = createMap(byId('map'));
const trip = initTrip(map, start.trip);
const sun = initSunPath(map, start.sun);

const tabs: Record<Tab, { button: HTMLElement; panel: HTMLElement }> = {
  trip: { button: byId('tab-trip'), panel: byId('panel-trip') },
  sun: { button: byId('tab-sun'), panel: byId('panel-sun') },
};

function showTab(tab: Tab, updateUrl: boolean): void {
  app.dataset.tab = tab;
  for (const [name, { button, panel }] of Object.entries(tabs)) {
    const active = name === tab;
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
    panel.hidden = !active;
  }
  byId('map-legend').classList.toggle('off', tab !== 'trip');
  // The map's box moves between the tabs on a phone, so let it measure itself again.
  map.resized();
  map.setTab(tab);
  if (tab === 'sun') sun.redraw();
  else sun.pause();
  if (updateUrl) (tab === 'trip' ? trip : sun).syncUrl();
}

for (const [name, { button }] of Object.entries(tabs)) {
  button.addEventListener('click', () => showTab(name as Tab, true));
  button.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const other: Tab = name === 'trip' ? 'sun' : 'trip';
    showTab(other, true);
    tabs[other].button.focus();
  });
}

let resizeTimer: ReturnType<typeof setTimeout> | undefined;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    map.resized();
    if (app.dataset.tab === 'sun') sun.redraw();
  }, 150);
});

showTab(start.tab, false);
// A shared trip link carries everything needed, so answer it straight away.
if (start.tab === 'trip' && trip.ready()) void trip.run();
