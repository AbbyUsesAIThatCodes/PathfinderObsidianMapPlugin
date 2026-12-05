// Creates the MapLibre map of Golarion from a DataBackend, plus helpers for the
// official popup texts and search index. Nothing here depends on Obsidian, so
// the dev harness (dev/harness.ts) can run it in a normal browser.

import * as maplibregl from "maplibre-gl";
import { Map as MlMap, setWorkerUrl, type MapGeoJSONFeature, type StyleSpecification } from "maplibre-gl";
import workerSource from "maplibre-worker-source";
import { readJson, type DataBackend } from "../data/backend";
import { TILE_SOURCE_KEY } from "./protocols";

let workerUrl: string | undefined;
function ensureWorker(): void {
  if (workerUrl) return;
  workerUrl = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
  setWorkerUrl(workerUrl);
}

export const WIKI_LOCATION_LAYERS = ["location-icons", "location-labels"];

/** The wiki location under (or within a few pixels of) a click. */
export function wikiLocationAt(map: MlMap, point: { x: number; y: number }, tolerance = 8): MapGeoJSONFeature | undefined {
  const layers = WIKI_LOCATION_LAYERS.filter((l) => map.getLayer(l));
  if (!layers.length) return undefined;
  const box: [[number, number], [number, number]] = [
    [point.x - tolerance, point.y - tolerance],
    [point.x + tolerance, point.y + tolerance],
  ];
  return map.queryRenderedFeatures(box, { layers }).find((f) => f.properties?.fid !== undefined);
}

/** The official style, re-pointed at our custom URL schemes. */
export async function loadStyle(backend: DataBackend): Promise<StyleSpecification> {
  const style = await readJson<StyleSpecification>(backend, "style.json");
  const src = style.sources[TILE_SOURCE_KEY] as { url?: string; attribution?: string };
  if (!src) throw new Error("style.json has no 'golarion' source; the map format may have changed");
  src.url = `pmtiles://${TILE_SOURCE_KEY}`;
  src.attribution =
    '<a href="https://map.pathfinderwiki.com">PathfinderWiki map</a> (CC BY-NC-SA 4.0), ' +
    '<a href="https://paizo.com/licenses/communityuse">Paizo CUP</a>, ' +
    '<a href="https://github.com/pf-wikis/mapping#acknowledgments">Acknowledgments</a>';
  style.glyphs = "golarion://fonts/{fontstack}/{range}.pbf";
  style.sprite = "golarion://sprites/sprites";
  return style;
}

export interface MapOptions {
  center?: [lng: number, lat: number];
  zoom?: number;
  /** Shrinks the UI for small embedded maps. */
  compact?: boolean;
}

export async function createGolarionMap(container: HTMLElement, backend: DataBackend, opts: MapOptions = {}): Promise<MlMap> {
  ensureWorker();
  const style = await loadStyle(backend);
  const map = new maplibregl.Map({
    container,
    style,
    center: opts.center ?? [-23.86, 46.1],
    zoom: opts.zoom ?? 3.5,
    attributionControl: false,
    pixelRatio: Math.max(window.devicePixelRatio || 1, 2),
    validateStyle: false,
    maxPitch: 0,
  });
  map.dragRotate.disable();
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  if (!opts.compact) {
    map.addControl(new maplibregl.ScaleControl({ unit: "imperial" }), "bottom-left");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");
  }
  map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
  map.on("error", (e) => console.warn("[golarion-map]", (e as unknown as { error?: Error }).error?.message ?? e));
  return map;
}

/** Popup HTML the official site shows when a wiki location is clicked. */
export class WikiTexts {
  private slices = new Map<number, Promise<Record<string, string>>>();
  constructor(private readonly backend: DataBackend) {}

  async get(fid: number): Promise<string | undefined> {
    const slice = fid % 10;
    let p = this.slices.get(slice);
    if (!p) {
      p = readJson<Record<string, string>>(this.backend, `extra/${slice}.json`).catch(() => ({}));
      this.slices.set(slice, p);
    }
    return (await p)[String(fid)];
  }
}

export interface SearchEntry {
  label: string;
  category: string;
  /** [west, south, east, north]; for single points west === east. */
  bbox: [number, number, number, number];
  isPoint: boolean;
  /** Set when the place does not exist in the era being searched: the era
   *  (timeIndex) in which it last existed, so the map can switch to it. */
  otherEraId?: number;
}

type TimeRange = { timeStart?: number; timeEnd?: number };

interface RawSearch {
  category: string;
  // bbox is [lng, lat] for points and [west, south, east, north] for areas.
  // timeIndex is the [timeStart, timeEnd) range of eras the shape applies to.
  entries: { label: string; timed: { timeIndex?: TimeRange; bbox: number[] }[] }[];
}

export interface SearchPlace {
  label: string;
  category: string;
  variants: { range: TimeRange; bbox: [number, number, number, number]; isPoint: boolean }[];
}

/** Loads the official search.json, keeping each place's shape per era. */
export async function loadSearchIndex(backend: DataBackend): Promise<SearchPlace[]> {
  const raw = await readJson<RawSearch[]>(backend, "search.json");
  const out: SearchPlace[] = [];
  for (const cat of raw) {
    for (const e of cat.entries) {
      const variants: SearchPlace["variants"] = [];
      for (const t of e.timed ?? []) {
        const b = t.bbox;
        if (b.length === 2) variants.push({ range: t.timeIndex ?? {}, bbox: [b[0], b[1], b[0], b[1]], isPoint: true });
        else if (b.length === 4) variants.push({ range: t.timeIndex ?? {}, bbox: b as SearchEntry["bbox"], isPoint: false });
      }
      if (variants.length) out.push({ label: e.label, category: cat.category, variants });
    }
  }
  return out;
}

const inRange = (id: number, r: TimeRange) => (r.timeStart ?? -Infinity) <= id && id < (r.timeEnd ?? Infinity);

/** One search entry per place, as it was in era `eraId` (0 = present). Places
 *  from other eras are included too, marked with the era they last existed in. */
export function searchEntriesForEra(places: SearchPlace[], eraId: number): SearchEntry[] {
  const out: SearchEntry[] = [];
  for (const p of places) {
    const here = p.variants.find((v) => inRange(eraId, v.range));
    if (here) {
      out.push({ label: p.label, category: p.category, bbox: here.bbox, isPoint: here.isPoint });
      continue;
    }
    // Most recent variant: the one with the highest (latest) end.
    const last = p.variants.reduce((a, b) => ((b.range.timeEnd ?? Infinity) > (a.range.timeEnd ?? Infinity) ? b : a));
    const lastEra = Math.min((last.range.timeEnd ?? 1) - 1, 0);
    out.push({ label: p.label, category: p.category, bbox: last.bbox, isPoint: last.isPoint, otherEraId: lastEra });
  }
  return out;
}

/** Pulls the article title and URL out of a popup's HTML. */
export function parseWikiPopup(html: string): { title?: string; url?: string } {
  const m = /<h3>\s*<a href="([^"]+)"[^>]*>([^<]+)<\/a>/.exec(html);
  if (!m) return {};
  const title = m[2].replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"');
  return { url: m[1], title };
}
