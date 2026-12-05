// Copies the current map build into a local folder for offline use (desktop).
// The folder layout mirrors the website, plus a manifest.json, so the same
// folder can also be served to phones or tablets by server/serve.mjs.
//
// The download goes to "<dir>.partial" first and replaces <dir> only once it
// is complete, so an interrupted download never breaks a working copy.

import * as fs from "fs";
import * as path from "path";
import type { StyleSpecification } from "maplibre-gl";
import { HttpBackend, NotFoundError, type MapManifest } from "./backend";
import { loadTimeline } from "../map/timeline";

const PIECE = 16 * 1024 * 1024;

export interface DownloadProgress {
  done: number;
  total: number;
  step: string;
}

export interface DownloadHandle {
  cancelled: boolean;
}

export async function downloadMap(
  source: HttpBackend,
  dir: string,
  onProgress: (p: DownloadProgress) => void,
  handle: DownloadHandle = { cancelled: false },
  /** Called right before the old copy is replaced (close open files here). */
  beforeSwap: () => Promise<void> = async () => {},
): Promise<MapManifest> {
  const manifest = await source.manifest();
  const tmp = `${dir}.partial`;
  await fs.promises.rm(tmp, { recursive: true, force: true });
  await fs.promises.mkdir(tmp, { recursive: true });

  const tileBytes = manifest.chunks.reduce((s, c) => s + c.size, 0);
  const progress: DownloadProgress = { done: 0, total: tileBytes + 4 * 1024 * 1024, step: "Preparing" };
  const report = (step: string) => onProgress({ ...progress, step });
  const check = () => {
    if (handle.cancelled) throw new Error("Download cancelled");
  };

  const save = async (rel: string, optional = false): Promise<ArrayBuffer | undefined> => {
    check();
    let data: ArrayBuffer;
    try {
      data = await source.readFile(rel);
    } catch (e) {
      if (optional && e instanceof NotFoundError) return undefined;
      throw e;
    }
    const out = path.join(tmp, ...rel.split("/"));
    await fs.promises.mkdir(path.dirname(out), { recursive: true });
    await fs.promises.writeFile(out, new Uint8Array(data));
    return data;
  };

  report("Style and search index");
  const styleBuf = (await save("style.json"))!;
  await save("search.json", true);
  // The timeline's eras come from the site's JavaScript; keep a copy offline.
  const timeline = await loadTimeline(source);
  if (timeline.source === "site")
    await fs.promises.writeFile(path.join(tmp, "timeline.json"), JSON.stringify({ eras: timeline.eras }, null, 2));
  for (let i = 0; i < 10; i++) await save(`extra/${i}.json`, true);

  report("Icons");
  for (const s of ["sprites", "sprites@2x"]) {
    await save(`sprites/${s}.json`);
    await save(`sprites/${s}.png`);
  }

  const style = JSON.parse(new TextDecoder().decode(styleBuf)) as StyleSpecification;
  const stacks = new Set<string>();
  for (const l of style.layers) {
    const f = (l.layout as Record<string, unknown> | undefined)?.["text-font"];
    if (Array.isArray(f) && f.every((x) => typeof x === "string")) stacks.add(f.join(","));
  }
  for (const stack of stacks) {
    for (let start = 0; start < 65536; start += 256) {
      if (start % 4096 === 0) report(`Fonts (${stack}, ${Math.round((start / 65536) * 100)}%)`);
      await save(`fonts/${stack}/${start}-${start + 255}.pbf`, true);
    }
  }
  progress.done += 4 * 1024 * 1024;

  for (const chunk of manifest.chunks) {
    const out = path.join(tmp, chunk.name);
    const fh = await fs.promises.open(out, "w");
    try {
      for (let off = 0; off < chunk.size; off += PIECE) {
        check();
        const len = Math.min(PIECE, chunk.size - off);
        const data = new Uint8Array(await source.readRange(chunk.name, off, len));
        if (data.byteLength !== len) throw new Error(`${chunk.name}: got ${data.byteLength} bytes at ${off}, wanted ${len}`);
        await fh.write(data, 0, len, off);
        progress.done += len;
        report(`Map tiles (${chunk.name})`);
      }
    } finally {
      await fh.close();
    }
  }

  const result: MapManifest = { ...manifest, downloadedAt: new Date().toISOString() };
  await fs.promises.writeFile(path.join(tmp, "manifest.json"), JSON.stringify(result, null, 2));

  report("Finishing");
  await beforeSwap();
  await fs.promises.rm(dir, { recursive: true, force: true });
  await fs.promises.rename(tmp, dir);
  return result;
}

export async function folderSize(dir: string): Promise<number> {
  let total = 0;
  const walk = async (d: string) => {
    for (const e of await fs.promises.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else total += (await fs.promises.stat(p)).size;
    }
  };
  await walk(dir).catch(() => undefined);
  return total;
}
