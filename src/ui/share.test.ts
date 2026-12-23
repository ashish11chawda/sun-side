import { describe, expect, it } from 'vitest';
import { readUrl, sunQuery, type SunState } from './share.ts';

const base: SunState = { at: { lat: 18.944, lng: 72.8231, name: 'Marine Drive' }, view: '3d', date: '2026-12-24', minutes: 990 };

describe('sun path link', () => {
  it('carries the place, day, time and the way of looking at it', () => {
    for (const view of ['3d', 'eye', 'map'] as const) {
      const back = readUrl(`?${sunQuery({ ...base, view })}`);
      expect(back.tab).toBe('sun');
      expect(back.sun.at).toEqual(base.at);
      expect(back.sun.date).toBe('2026-12-24');
      expect(back.sun.minutes).toBe(990);
      // 3D is what a link opens in, so it is not spelled out.
      expect(back.sun.view).toBe(view === '3d' ? undefined : view);
    }
    expect(sunQuery(base)).not.toContain('view=');
  });

  it('ignores a view it does not know', () => {
    expect(readUrl('?tab=sun&view=upside-down').sun.view).toBeUndefined();
  });

  it('writes a time between two slider steps as a whole minute', () => {
    // Playing the day, or dragging the sun, leaves the clock between minutes.
    expect(sunQuery({ ...base, minutes: 428.6 })).toContain('time=07%3A09');
    expect(sunQuery({ ...base, minutes: 1439.9 })).toContain('time=23%3A59');
  });
});
