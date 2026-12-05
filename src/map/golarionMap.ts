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
}

interface RawSearch {
  category: string;
  // bbox is [lng, lat] for points and [west, south, east, north] for areas.
  entries: { label: string; timed: { timeIndex?: { timeStart?: number; timeEnd?: number }; bbox: number[] }[] }[];
}

/** Flattens the official search.json to one entry per place (current era). */
export async function loadSearchIndex(backend: DataBackend): Promise<SearchEntry[]> {
  const raw = await readJson<RawSearch[]>(backend, "search.json");
  const out: SearchEntry[] = [];
  for (const cat of raw) {
    for (const e of cat.entries) {
      if (!e.timed?.length) continue;
      // timeIndex 0 is the present day (the style's default).
      const now = e.timed.find((t) => (t.timeIndex?.timeStart ?? -Infinity) <= 0 && 0 <= (t.timeIndex?.timeEnd ?? Infinity));
      const b = (now ?? e.timed[e.timed.length - 1]).bbox;
      if (b.length === 2) out.push({ label: e.label, category: cat.category, bbox: [b[0], b[1], b[0], b[1]], isPoint: true });
      else if (b.length === 4) out.push({ label: e.label, category: cat.category, bbox: b as SearchEntry["bbox"], isPoint: false });
    }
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
