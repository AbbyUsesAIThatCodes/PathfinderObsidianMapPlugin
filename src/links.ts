// Links from notes to the map. They are ordinary obsidian:// URLs, so they work
// in reading view, live preview, and even from outside Obsidian:
//
//   [Absalom](obsidian://golarion-map?lat=46.11&lng=-23.86&zoom=9)
//   [Absalom](obsidian://golarion-map?note=Places/Absalom)   -> that note's pin
//   [Cheliax in 4710](obsidian://golarion-map?lat=40&lng=-25&zoom=5&year=4710)
//   [The Inner Sea in 4700](obsidian://golarion-map?year=4700) -> only sets the year
//
// The "vault" parameter Obsidian adds for other vaults is accepted and ignored.

export const PROTOCOL_ACTION = "golarion-map";

export interface MapTarget {
  lat?: number;
  lng?: number;
  zoom?: number;
  note?: string;
  /** Show the map as it was in this year (AR). */
  year?: number;
}

export function parseTarget(params: Record<string, string>): MapTarget | undefined {
  const t: MapTarget = {};
  const num = (s: string | undefined) => (s === undefined || s === "" ? undefined : Number(s));
  const lat = num(params.lat);
  const lng = num(params.lng ?? params.lon);
  const zoom = num(params.zoom ?? params.z);
  if (lat !== undefined && lng !== undefined && Number.isFinite(lat) && Number.isFinite(lng)) {
    t.lat = lat;
    t.lng = lng;
  }
  if (zoom !== undefined && Number.isFinite(zoom)) t.zoom = zoom;
  if (params.note) t.note = params.note;
  const year = num(params.year);
  if (year !== undefined && Number.isFinite(year)) t.year = Math.round(year);
  return t.lat !== undefined || t.note || t.year !== undefined ? t : undefined;
}

export function locationUrl(lat: number, lng: number, zoom?: number, year?: number): string {
  const p = [`lat=${lat.toFixed(5)}`, `lng=${lng.toFixed(5)}`];
  if (zoom !== undefined) p.push(`zoom=${(Math.round(zoom * 10) / 10).toString()}`);
  if (year !== undefined) p.push(`year=${year}`);
  return `obsidian://${PROTOCOL_ACTION}?${p.join("&")}`;
}

export function noteUrl(path: string): string {
  return `obsidian://${PROTOCOL_ACTION}?note=${encodeURIComponent(path.replace(/\.md$/, ""))}`;
}

export function markdownLink(text: string, url: string): string {
  return `[${text.replace(/[[\]]/g, "")}](${url})`;
}
