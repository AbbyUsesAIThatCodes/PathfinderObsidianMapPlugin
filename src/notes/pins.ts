// Pins live in note frontmatter, so they sync, version and search like the rest
// of the vault:
//
//   ---
//   golarion: [46.1, -23.86]     # [latitude, longitude]
//   golarion-zoom: 9             # optional: zoom used when jumping here
//   golarion-color: "#c0392b"    # optional: pin colour
//   ---
//
// The property name is configurable. "lat, lng" strings are accepted too.

import { App, TFile } from "obsidian";
import type { Pin } from "../map/pinLayer";

export interface NotePin extends Pin {
  file: TFile;
  zoom?: number;
}

export function parseLatLng(value: unknown): [lat: number, lng: number] | undefined {
  let parts: unknown[] | undefined;
  if (Array.isArray(value)) parts = value;
  else if (typeof value === "string") parts = value.split(/[,\s]+/).filter(Boolean);
  if (!parts || parts.length < 2) return undefined;
  const lat = Number(parts[0]);
  const lng = Number(parts[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return undefined;
  return [lat, lng];
}

export const round = (n: number, digits = 5) => Number(n.toFixed(digits));

export class PinStore {
  constructor(
    private readonly app: App,
    private readonly key: () => string,
  ) {}

  pinFor(file: TFile): NotePin | undefined {
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
    if (!fm) return undefined;
    const key = this.key();
    const ll = parseLatLng(fm[key]);
    if (!ll) return undefined;
    const zoom = Number(fm[`${key}-zoom`]);
    const color = fm[`${key}-color`];
    return {
      id: file.path,
      file,
      name: file.basename,
      lat: ll[0],
      lng: ll[1],
      zoom: Number.isFinite(zoom) ? zoom : undefined,
      color: typeof color === "string" ? color : undefined,
    };
  }

  all(): NotePin[] {
    const out: NotePin[] = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      const p = this.pinFor(f);
      if (p) out.push(p);
    }
    return out;
  }

  async setLocation(file: TFile, lat: number, lng: number, zoom?: number): Promise<void> {
    const key = this.key();
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      fm[key] = [round(lat), round(lng)];
      if (zoom !== undefined) fm[`${key}-zoom`] = Math.round(zoom * 10) / 10;
    });
  }

  async remove(file: TFile): Promise<void> {
    const key = this.key();
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      delete fm[key];
      delete fm[`${key}-zoom`];
      delete fm[`${key}-color`];
    });
  }

  async setColor(file: TFile, color: string | undefined): Promise<void> {
    const key = this.key();
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      if (color) fm[`${key}-color`] = color;
      else delete fm[`${key}-color`];
    });
  }
}
