import { backupSearch } from '../places/nominatim.ts';
import { searchPlaces } from '../places/photon.ts';
import type { Place } from '../routes/types.ts';
import { esc } from './dom.ts';

export interface PlaceInput {
  root: HTMLElement;
  get(): Place | null;
  set(place: Place | null): void;
  /** True when something is typed but no place has been picked. */
  hasLooseText(): boolean;
  focus(): void;
}

interface Options {
  id: string;
  label: string;
  placeholder: string;
  /** Whether to list stations before other places; read at search time, as it follows the transport. */
  stationsFirst: () => boolean;
  onChange: (place: Place | null) => void;
}

/** Wait this long after the last keystroke before searching, so the shared server gets one request per pause. */
const PAUSE_MS = 350;
const MIN_CHARS = 3;

/** A text box that searches for places as you type and lets you pick one. */
export function createPlaceInput(opts: Options): PlaceInput {
  const root = document.createElement('div');
  root.className = 'field place';
  root.innerHTML = `
    <label for="${opts.id}">${esc(opts.label)}</label>
    <div class="combo">
      <input id="${opts.id}" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false"
        aria-controls="${opts.id}-list" autocomplete="off" autocapitalize="words" spellcheck="false"
        enterkeyhint="search" placeholder="${esc(opts.placeholder)}" />
      <ul id="${opts.id}-list" role="listbox" hidden></ul>
    </div>`;
  const input = root.querySelector('input')!;
  const list = root.querySelector('ul')!;

  let value: Place | null = null;
  let results: Place[] = [];
  /** The text the current `results` answer. */
  let resultsFor = '';
  let active = -1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let request: AbortController | null = null;
  /** The main search failed for this text, and the backup can be asked for it. */
  let backupFor: string | null = null;

  const close = (): void => {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    active = -1;
  };

  const open = (): void => {
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };

  const showMessage = (message: string): void => {
    list.innerHTML = `<li class="combo-note" role="presentation">${esc(message)}</li>`;
    open();
  };

  const renderResults = (): void => {
    list.innerHTML = results
      .map(
        (place, i) => `
        <li role="option" id="${opts.id}-opt-${i}" data-index="${i}" aria-selected="${i === active}">
          <span class="combo-name">${esc(place.name)}${place.station ? '<span class="tag">station</span>' : ''}</span>
          ${place.detail ? `<span class="combo-detail">${esc(place.detail)}</span>` : ''}
        </li>`,
      )
      .join('');
    if (active >= 0) input.setAttribute('aria-activedescendant', `${opts.id}-opt-${active}`);
    else input.removeAttribute('aria-activedescendant');
    open();
  };

  const pick = (place: Place): void => {
    value = place;
    input.value = place.name;
    close();
    opts.onChange(place);
  };

  /** `backup` is the slower second search, run only when the person asks for it. */
  const search = async (text: string, backup = false): Promise<void> => {
    request?.abort();
    request = new AbortController();
    const mine = request;
    backupFor = null;
    // The list only ever opens under a focused field; an answer that arrives after the person has moved on is handled below.
    const focused = (): boolean => document.activeElement === input;
    if (focused()) showMessage('Searching…');
    try {
      const find = backup ? backupSearch : searchPlaces;
      const found = await find(text, opts.stationsFirst(), mine.signal);
      if (mine.signal.aborted) return;
      results = found;
      resultsFor = text;
      active = -1;
      if (!focused()) {
        // Typed a name and moved on before the answer came: take the best match, as blur does.
        if (!value && found.length > 0 && input.value.trim() === text) pick(found[0]);
        else close();
      } else if (found.length === 0) {
        showMessage('No place found. Try another spelling.');
      } else {
        renderResults();
      }
    } catch {
      if (mine.signal.aborted) return;
      results = [];
      if (backup) {
        if (focused()) showMessage('Search is not answering. Check your connection and try again in a moment.');
        else close();
      } else {
        backupFor = text;
        list.innerHTML =
          '<li class="combo-note" role="option" data-backup aria-selected="false">Search is not answering. <u>Try the backup search</u></li>';
        if (focused()) open();
      }
    }
  };

  /** Drops any search that is waiting or under way. */
  const cancelSearch = (): void => {
    clearTimeout(timer);
    request?.abort();
    results = [];
    backupFor = null;
  };

  input.addEventListener('input', () => {
    if (value) {
      value = null;
      opts.onChange(null);
    }
    cancelSearch();
    // The results on screen answered the old text; take them away so they cannot be picked.
    list.innerHTML = '';
    close();
    const text = input.value.trim();
    if (text.length < MIN_CHARS) return;
    timer = setTimeout(() => void search(text), PAUSE_MS);
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      close();
      return;
    }
    if (event.key === 'Enter' && backupFor !== null) {
      event.preventDefault();
      void search(backupFor, true);
      return;
    }
    if (list.hidden || results.length === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      active = (active + step + results.length) % results.length;
      renderResults();
      list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      // Enter picks a place; it must not also send the form.
      event.preventDefault();
      pick(results[Math.max(0, active)]);
    }
  });

  input.addEventListener('focus', () => {
    if (value) return;
    if (results.length > 0 && resultsFor === input.value.trim()) renderResults();
    else if (backupFor !== null) open();
  });

  input.addEventListener('blur', () => {
    // Typed a name and moved on without picking: take the highlighted match, or the best one,
    // rather than leave the field unresolved.
    if (!value && results.length > 0 && resultsFor === input.value.trim()) pick(results[Math.max(0, active)]);
    else close();
  });

  // Keep focus in the text box while a result is pressed, so blur does not pick the first result instead.
  list.addEventListener('pointerdown', (event) => event.preventDefault());
  list.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    if (target.closest('[data-backup]') && backupFor !== null) {
      void search(backupFor, true);
      return;
    }
    const item = target.closest<HTMLElement>('[data-index]');
    const place = item ? results[Number(item.dataset.index)] : undefined;
    if (place) pick(place);
  });

  return {
    root,
    get: () => value,
    set(place) {
      cancelSearch();
      value = place;
      input.value = place?.name ?? '';
      close();
    },
    hasLooseText: () => !value && input.value.trim().length > 0,
    focus: () => input.focus(),
  };
}
