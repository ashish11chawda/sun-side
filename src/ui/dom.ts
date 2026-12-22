export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escapes text for use inside HTML. Place names come from search results and shared links. */
export const esc = (text: string): string => text.replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

let toastTimer: ReturnType<typeof setTimeout> | undefined;

export function toast(message: string): void {
  const node = byId('toast');
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    node.hidden = true;
  }, 2600);
}

export type Tab = 'trip' | 'sun';

/** The tab on screen. The address bar belongs to it: work finishing for the other tab must not rewrite it. */
export const activeTab = (): Tab => (byId('app').dataset.tab === 'sun' ? 'sun' : 'trip');

/** True on phone-width screens, where the panel and the map stack. */
export const isNarrow = (): boolean => window.matchMedia('(max-width: 899px)').matches;
