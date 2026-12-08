import type { PingId } from '../pings';

type Ink = readonly [string, string];
const signal: Record<PingId, Ink> = {
  danger: ['#a94238', 'M24 6 43 39H5L24 6Zm0 13v8m0 6h.01'],
  push: ['#38654c', 'M8 34h29M12 26l12-13 12 13m-19-8 7-8 7 8'],
  omw: ['#365d88', 'M9 36c4-15 13-19 28-18m-8-8 10 8-10 8M10 38h.01'],
  allin: ['#9c5a28', 'M7 10l15 12L7 34m34-24L26 22l15 12M19 36l5 7 5-7'],
  assist: ['#38654c', 'M6 26h9l6-14 6 24 6-10h9M24 6h.01M24 42h.01'],
  needvision: ['#426d61', 'M5 24s6-12 19-12 19 12 19 12-6 12-19 12S5 24 5 24Zm19-4v8m-4-4h8'],
  missing: ['#886624', 'M16 16a8 8 0 1 1 12 7c-4 2-4 4-4 7m0 8h.01'],
  enemyvision: ['#a94238', 'M5 24s6-12 19-12 19 12 19 12-6 12-19 12S5 24 5 24Zm19-5v7m0 5h.01'],
  generic: ['#365d88', 'M35 19c0 9-11 19-11 19S13 28 13 19a11 11 0 1 1 22 0Zm-11-1h.01'],
  bait: ['#886624', 'M27 9v21a9 9 0 1 1-18 0m0 0 5-5m13-11h9m-4-5v10'],
  visioncleared: ['#365d88', 'M6 24s5-11 18-11 18 11 18 11-5 11-18 11S6 24 6 24Zm12 0 4 4 8-9'],
  missingflip: ['#886624', 'M24 10h.01m0 7c0 4-1 5-5 7a8 8 0 1 0 12 7'],
};
const face = 'M39 24a15 15 0 1 1-30 0 15 15 0 0 1 30 0Z';
const reaction: Readonly<Record<string, Ink>> = {
  facepalm: ['#6d563f', face + 'M36 18 24 29m-7-9h.01M17 33q4-5 9-3'],
  unworthy_cn: ['#73578a', face + 'M15 19l5 2m8 0 5-2m-5 12H20'],
  poro_snax: ['#9c5a28', 'M12 17h24l-3 22H15l-3-22Zm0 0c-2-9 8-11 12-6 4-5 14-3 12 6m-17 7v9m10-9v9'],
  sad_kitten: ['#365d88', 'M10 24v-9l8 4a15 15 0 0 1 12 0l8-4v9c0 8-6 13-14 13s-14-5-14-13Zm6 3h.01m14 0h.01m-10 5q4-4 8 0'],
  cheeky_poro: ['#426d61', face + 'M14 20l4 2 4-2m9 1h.01M17 28h15c-3 8-12 7-15 0'],
  angry_kitty: ['#a94238', 'M10 24v-9l8 4a15 15 0 0 1 12 0l8-4v9c0 8-6 13-14 13s-14-5-14-13Zm6 0 5 2m6 0 5-2m-12 8h8'],
  gg_heart: ['#a94238', 'M24 37C19 32 7 26 9 16c2-8 10-9 15-3 5-6 13-5 15 3 2 10-10 16-15 21Z'],
  bee_happy: ['#886624', 'M14 22c-7-5-5-11 1-11 4 0 6 2 9 5 3-3 5-5 9-5 6 0 8 6 1 11m4 5c0 9-6 13-14 13s-14-4-14-13 6-12 14-12 14 3 14 12Zm-20 0h.01m12 0h.01m-12 5q6 5 12 0'],
  bee_mad: ['#9c5a28', 'M14 22c-7-5-5-11 1-11 4 0 6 2 9 5 3-3 5-5 9-5 6 0 8 6 1 11m4 5c0 9-6 13-14 13s-14-4-14-13 6-12 14-12 14 3 14 12Zm-21-3 5 3m4 0 5-3m-11 10h8'],
  okay: ['#38654c', face + 'M16 24l6 6 11-13'],
  wahaha: ['#886624', face + 'M14 21l5-2 4 2m3 0 4-2 4 2m-19 6h18c0 8-18 8-18 0Z'],
  teamwork: ['#426d61', 'M16 21c-6 0-9-6-6-10s9-3 11 1c1 4-1 9-5 9Zm16 0c-6 0-9-6-6-10s9-3 11 1c1 4-1 9-5 9ZM6 38c0-9 4-13 10-13 3 0 6 1 8 4 2-3 5-4 8-4 6 0 10 4 10 13'],
};

function svg([ink, d]: Ink): string {
  // Only internal vector constants are encoded; no room data or imported file goes into the markup.
  return 'data:image/svg+xml,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect x="2" y="2" width="44" height="44" rx="12" fill="#fffaf0" stroke="${ink}" stroke-opacity=".25"/><path d="${d}" fill="none" stroke="${ink}" stroke-width="2.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  );
}
const cachedSignals = new Map(Object.entries(signal).map(([id, ink]) => [id, svg(ink)]));
const cachedReactions = new Map(Object.entries(reaction).map(([id, ink]) => [id, svg(ink)]));
export const sketchSignal = (id: PingId): string => cachedSignals.get(id) ?? cachedSignals.get('generic')!;
export const sketchReaction = (id: string): string | undefined => cachedReactions.get(id);
