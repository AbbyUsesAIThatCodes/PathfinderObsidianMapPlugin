// Runs the map core (data backend, protocols, style, pins, popups texts) in a
// plain browser page, without Obsidian. Used for development and testing.
//
//   npm run harness   -> http://localhost:8790/?src=proxy   (official site, via a local proxy)
//                        http://localhost:8790/?src=http://localhost:8765   (server/serve.mjs)

import { HttpBackend } from "../src/data/backend";
import { registerProtocols } from "../src/map/protocols";
import { createGolarionMap, loadSearchIndex, parseWikiPopup, wikiLocationAt, WikiTexts } from "../src/map/golarionMap";
import { PinLayer, type Pin } from "../src/map/pinLayer";
import { applyEra, loadTimeline, present } from "../src/map/timeline";
import { TimeSlider } from "../src/map/timeSlider";

const log = (msg: string) => {
  const el = document.getElementById("log")!;
  el.textContent = `${new Date().toLocaleTimeString()} ${msg}\n` + el.textContent;
  console.log(msg);
};

const params = new URLSearchParams(location.search);
const src = params.get("src") ?? "proxy";
const root = src === "proxy" ? `${location.origin}/proxy` : src;

const backend = new HttpBackend(root);
const manifest = await backend.manifest();
log(`manifest: build ${manifest.version}, chunks ${manifest.chunks.map((c) => `${c.name}=${c.size}`).join(", ")}`);
await registerProtocols(backend);

const map = await createGolarionMap(document.getElementById("map")!, backend, { center: [-23.86, 46.1], zoom: 5 });
(window as unknown as Record<string, unknown>).map = map;

const pins: Pin[] = [
  { id: "Places/Test A.md", name: "Test pin A", lat: 46.11, lng: -23.86 },
  { id: "Places/Absalom.md", name: "Absalom (test pin)", lat: 30.8886, lng: -0.2343, color: "#2e86c1" },
];
const events: string[] = [];
(window as unknown as Record<string, unknown>).pinEvents = events;
const timeline = await loadTimeline(backend);
log(`timeline (${timeline.source}): ${timeline.eras.length} eras, ${timeline.eras[0].label} … ${present(timeline).label}`);
const slider = new TimeSlider(timeline, present(timeline), (era) => {
  applyEra(map, era);
  log(`era -> ${era.id} (${era.label})`);
});
map.addControl(slider, "top-left");
(window as unknown as Record<string, unknown>).timeline = timeline;

const layer = new PinLayer(map, {
  onOpen: (p) => (events.push(`open ${p.id}`), log(`open ${p.id}`)),
  onMenu: (p) => (events.push(`menu ${p.id}`), log(`menu ${p.id}`)),
  onMove: (p, lng, lat) => (events.push(`move ${p.id} ${lat.toFixed(3)},${lng.toFixed(3)}`), log(`move ${p.id} -> ${lat.toFixed(3)}, ${lng.toFixed(3)}`)),
});
layer.setPins(pins);
(window as unknown as Record<string, unknown>).pinLayer = layer;

const texts = new WikiTexts(backend);
map.on("click", async (e) => {
  const f = wikiLocationAt(map, e.point);
  if (!f) return log(`click ${e.lngLat.lat.toFixed(3)}, ${e.lngLat.lng.toFixed(3)} (no wiki location)`);
  const html = await texts.get(Number(f.properties.fid));
  log(`wiki location fid=${f.properties.fid}: ${JSON.stringify(parseWikiPopup(html ?? ""))}`);
});

map.on("load", async () => {
  log("map loaded");
  const idx = await loadSearchIndex(backend);
  log(`search index: ${idx.length} entries, e.g. ${idx.slice(0, 3).map((e) => e.label).join(", ")}`);
  (window as unknown as Record<string, unknown>).searchIndex = idx;
  log(`search: ${idx.reduce((n, p) => n + p.variants.length, 0)} era shapes for ${idx.length} places`);
});
map.on("idle", () => log(`idle at zoom ${map.getZoom().toFixed(1)}`));
