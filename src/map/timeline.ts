// The map's timeline: Golarion's borders and nation/region labels change over
// the years. Every feature in the tiles carries timeIndexStart/timeIndexEnd,
// and the official style shows it when  start <= timeIndex < end,  reading
// timeIndex from MapLibre's global state. timeIndex 0 is the present day and
// older eras count down (-1, -2, ...).
//
// The years that each index stands for are not in the tiles; the official
// site compiles them into its JavaScript bundle. So, in order of preference:
//   1. timeline.json in an offline copy / self-hosted copy (written on download),
//   2. read from the official site's bundle (matches the build exactly),
//   3. the snapshot below, taken from pf-wikis/mapping frontend/gen/timeMeta.ts.

import type { Map as MlMap } from "maplibre-gl";
import { readJson, type DataBackend } from "../data/backend";

export interface Era {
  /** The style's timeIndex: 0 = present, negative = earlier. */
  id: number;
  /** First year (AR) of the era; null = open-ended into the past. */
  start: number | null;
  /** First year after the era; null = continues to the present. */
  end: number | null;
  /** The year the official site uses for this era. */
  year: number;
  /** Plain text, e.g. "4609 AR – 4631 AR". */
  label: string;
}

export interface Timeline {
  eras: Era[]; // oldest first
  source: "offline" | "site" | "built-in";
}

// Snapshot of the official eras, read by parseBundle() from map build 1796439694
// (5 Dec 2026). Only used when neither of the sources above is available.
const SNAPSHOT: [id: number, start: number | null, end: number | null, year: number][] = [
  [-16, null, 4609, 4608],
  [-15, 4609, 4632, 4609],
  [-14, 4632, 4633, 4632],
  [-13, 4633, 4640, 4633],
  [-12, 4640, 4655, 4640],
  [-11, 4655, 4661, 4655],
  [-10, 4661, 4667, 4661],
  [-9, 4667, 4669, 4667],
  [-8, 4669, 4710, 4669],
  [-7, 4710, 4711, 4710],
  [-6, 4711, 4716, 4711],
  [-5, 4716, 4717, 4716],
  [-4, 4717, 4718, 4717],
  [-3, 4718, 4719, 4718],
  [-2, 4719, 4720, 4719],
  [-1, 4720, 4726, 4720],
  [0, 4726, null, 4726],
];

export function labelFor(start: number | null, end: number | null): string {
  if (start === null && end !== null) return `before ${end} AR`;
  if (end === null && start !== null) return `since ${start} AR`;
  if (start !== null && end !== null) return end - start <= 1 ? `${start} AR` : `${start} AR – ${end - 1} AR`;
  return "all eras";
}

function era(id: number, start: number | null, end: number | null, year: number): Era {
  return { id, start, end, year, label: labelFor(start, end) };
}

export const BUILT_IN: Timeline = { eras: SNAPSHOT.map(([id, s, e, y]) => era(id, s, e, y)), source: "built-in" };

/** Checks that eras are contiguous ids ending at 0, oldest first. */
function valid(eras: Era[]): boolean {
  if (eras.length < 2 || eras[eras.length - 1].id !== 0) return false;
  return eras.every((e, i) => i === 0 || e.id === eras[i - 1].id + 1);
}

/** Pulls the eras out of the official site's minified JavaScript bundle. */
export function parseBundle(js: string): Era[] | undefined {
  const re = /\{id:(-?\d+),label:`[^`]*`,representativeYear:(\d+),start:(null|\d+),end:(null|\d+)\}/g;
  const found = new Map<number, Era>();
  for (const m of js.matchAll(re)) {
    const num = (s: string) => (s === "null" ? null : Number(s));
    const e = era(Number(m[1]), num(m[3]), num(m[4]), Number(m[2]));
    found.set(e.id, e);
  }
  const eras = [...found.values()].sort((a, b) => a.id - b.id);
  return valid(eras) ? eras : undefined;
}

async function fromSite(backend: DataBackend): Promise<Era[] | undefined> {
  if (!backend.readSitePage) return undefined;
  const html = await backend.readSitePage("index.html");
  const src = html && /src="([^"]*\/assets\/index-[^"]+\.js)"/.exec(html)?.[1];
  if (!src) return undefined;
  const js = await backend.readSitePage(src);
  return js ? parseBundle(js) : undefined;
}

export async function loadTimeline(backend: DataBackend): Promise<Timeline> {
  try {
    const t = await readJson<{ eras: Era[] }>(backend, "timeline.json");
    if (valid(t.eras)) return { eras: t.eras, source: "offline" };
  } catch {
    /* not an offline copy, or an older one */
  }
  try {
    const eras = await fromSite(backend);
    if (eras) return { eras, source: "site" };
  } catch (e) {
    console.warn("[golarion-map] could not read the timeline from the site", e);
  }
  return BUILT_IN;
}

export function eraForYear(t: Timeline, year: number): Era {
  return (
    t.eras.find((e) => (e.start ?? -Infinity) <= year && year < (e.end ?? Infinity)) ??
    (year < (t.eras[0].end ?? Infinity) ? t.eras[0] : t.eras[t.eras.length - 1])
  );
}

export function eraById(t: Timeline, id: number): Era {
  return t.eras.find((e) => e.id === id) ?? t.eras[t.eras.length - 1];
}

export function present(t: Timeline): Era {
  return t.eras[t.eras.length - 1];
}

/** Shows the map as it was in `era`. Safe to call before the style loads. */
export function applyEra(map: MlMap, e: Era): void {
  const set = () => map.setGlobalStateProperty("timeIndex", e.id);
  if (map.isStyleLoaded()) set();
  else map.once("style.load", set);
}

/** Does a [timeStart, timeEnd) range from the search index include this era? */
export function inEra(e: Era, range: { timeStart?: number; timeEnd?: number } | undefined): boolean {
  return (range?.timeStart ?? -Infinity) <= e.id && e.id < (range?.timeEnd ?? Infinity);
}
