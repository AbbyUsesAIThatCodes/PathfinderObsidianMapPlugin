// Checks for the timeline, search-by-era and link parsing.  npm test
import assert from "node:assert/strict";
import { BUILT_IN, eraForYear, labelFor, loadTimeline, parseBundle, present } from "../src/map/timeline";
import { searchEntriesForEra, type SearchPlace } from "../src/map/golarionMap";
import { locationUrl, parseTarget } from "../src/links";
import type { DataBackend } from "../src/data/backend";

let n = 0;
const test = async (name: string, fn: () => unknown) => {
  await fn();
  n++;
  console.log(`ok - ${name}`);
};

await test("built-in eras are contiguous and end at the present", () => {
  const ids = BUILT_IN.eras.map((e) => e.id);
  assert.deepEqual(ids, Array.from({ length: ids.length }, (_, i) => ids[0] + i));
  assert.equal(present(BUILT_IN).id, 0);
  assert.equal(present(BUILT_IN).end, null);
});

await test("years map to the era that contains them", () => {
  assert.equal(eraForYear(BUILT_IN, 4707).label, "4669 AR – 4709 AR");
  assert.equal(eraForYear(BUILT_IN, 4710).label, "4710 AR");
  assert.equal(eraForYear(BUILT_IN, 4726).id, 0);
  assert.equal(eraForYear(BUILT_IN, 9999).id, 0);
  assert.equal(eraForYear(BUILT_IN, 4000).id, BUILT_IN.eras[0].id);
});

await test("labels", () => {
  assert.equal(labelFor(null, 4609), "before 4609 AR");
  assert.equal(labelFor(4726, null), "since 4726 AR");
  assert.equal(labelFor(4632, 4633), "4632 AR");
  assert.equal(labelFor(4609, 4632), "4609 AR – 4631 AR");
});

const bundle =
  "x={id:-2,label:`<a>a</a>`,representativeYear:4600,start:null,end:4610},y=[{id:-1,label:`b`,representativeYear:4610,start:4610,end:4700}]," +
  "z={id:0,label:`since`,representativeYear:4700,start:4700,end:null}";

await test("eras are read from a minified bundle", () => {
  const eras = parseBundle(bundle)!;
  assert.deepEqual(
    eras.map((e) => [e.id, e.start, e.end, e.year]),
    [
      [-2, null, 4610, 4600],
      [-1, 4610, 4700, 4610],
      [0, 4700, null, 4700],
    ],
  );
  assert.equal(parseBundle("nothing here"), undefined);
  assert.equal(parseBundle(bundle.replace("id:-1", "id:-5")), undefined, "gaps are rejected");
});

const fakeBackend = (files: Record<string, string>, site?: Record<string, string>): DataBackend => ({
  label: "fake",
  manifest: async () => ({ version: "1", chunks: [] }),
  readFile: async (p) => {
    if (!(p in files)) throw new Error("404");
    return new TextEncoder().encode(files[p]).buffer as ArrayBuffer;
  },
  readRange: async () => new ArrayBuffer(0),
  readSitePage: site ? async (p) => site[p] : undefined,
});

await test("timeline source order: offline copy, then site, then built-in", async () => {
  const eras = parseBundle(bundle)!;
  assert.equal((await loadTimeline(fakeBackend({ "timeline.json": JSON.stringify({ eras }) }))).source, "offline");
  const site = { "index.html": '<script src="/123/assets/index-Ab_1.js">', "/123/assets/index-Ab_1.js": bundle };
  const fromSite = await loadTimeline(fakeBackend({}, site));
  assert.equal(fromSite.source, "site");
  assert.equal(fromSite.eras.length, 3);
  assert.equal((await loadTimeline(fakeBackend({}))).source, "built-in");
});

await test("search follows the era", () => {
  const places: SearchPlace[] = [
    { label: "Always", category: "x", variants: [{ range: {}, bbox: [1, 1, 1, 1], isPoint: true }] },
    {
      label: "Changes",
      category: "nations",
      variants: [
        { range: { timeEnd: -5 }, bbox: [0, 0, 1, 1], isPoint: false },
        { range: { timeStart: -5 }, bbox: [0, 0, 2, 2], isPoint: false },
      ],
    },
    { label: "Gone", category: "nations", variants: [{ range: { timeStart: -16, timeEnd: -8 }, bbox: [5, 5, 6, 6], isPoint: false }] },
    { label: "New", category: "nations", variants: [{ range: { timeStart: -2 }, bbox: [7, 7, 8, 8], isPoint: false }] },
  ];
  const now = Object.fromEntries(searchEntriesForEra(places, 0).map((e) => [e.label, e]));
  assert.deepEqual(now.Changes.bbox, [0, 0, 2, 2]);
  assert.equal(now.Always.otherEraId, undefined);
  assert.equal(now.Gone.otherEraId, -9, "last era it existed in");
  const old = Object.fromEntries(searchEntriesForEra(places, -10).map((e) => [e.label, e]));
  assert.deepEqual(old.Changes.bbox, [0, 0, 1, 1]);
  assert.equal(old.Gone.otherEraId, undefined);
  assert.equal(old.New.otherEraId, 0);
});

await test("links carry the year", () => {
  assert.match(locationUrl(40, -25, 5, 4710), /&year=4710$/);
  assert.doesNotMatch(locationUrl(40, -25, 5), /year/);
  assert.deepEqual(parseTarget({ lat: "40", lng: "-25", zoom: "5", year: "4710" }), { lat: 40, lng: -25, zoom: 5, year: 4710 });
  assert.deepEqual(parseTarget({ year: "4700" }), { year: 4700 });
  assert.equal(parseTarget({ zoom: "4" }), undefined);
});

console.log(`\n${n} checks passed`);
