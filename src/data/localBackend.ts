// Offline map data on the local disk (desktop only: uses Node's fs).
// Only the bytes MapLibre asks for are read, so the ~700 MB tile archive is
// never loaded into memory.

import * as fs from "fs";
import * as path from "path";
import { DataBackend, MapManifest, NotFoundError } from "./backend";

export class LocalBackend implements DataBackend {
  readonly label: string;
  private handles = new Map<string, Promise<fs.promises.FileHandle>>();
  private manifestPromise: Promise<MapManifest> | undefined;

  constructor(private readonly dir: string) {
    this.label = dir;
  }

  static hasData(dir: string): boolean {
    return fs.existsSync(path.join(dir, "manifest.json"));
  }

  private resolve(rel: string): string {
    const full = path.resolve(this.dir, rel);
    if (!full.startsWith(path.resolve(this.dir) + path.sep)) throw new Error(`Bad path ${rel}`);
    return full;
  }

  manifest(): Promise<MapManifest> {
    this.manifestPromise ??= fs.promises
      .readFile(this.resolve("manifest.json"), "utf8")
      .then((t) => JSON.parse(t) as MapManifest);
    return this.manifestPromise;
  }

  async readFile(rel: string): Promise<ArrayBuffer> {
    try {
      const buf = await fs.promises.readFile(this.resolve(rel));
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new NotFoundError(`${rel} not found`);
      throw e;
    }
  }

  async readRange(rel: string, offset: number, length: number): Promise<ArrayBuffer> {
    let handle = this.handles.get(rel);
    if (!handle) {
      handle = fs.promises.open(this.resolve(rel), "r");
      this.handles.set(rel, handle);
    }
    const buf = new Uint8Array(length);
    const { bytesRead } = await (await handle).read(buf, 0, length, offset);
    if (bytesRead !== length) throw new Error(`Short read in ${rel}: ${bytesRead}/${length} bytes`);
    return buf.buffer;
  }

  async close(): Promise<void> {
    const all = [...this.handles.values()];
    this.handles.clear();
    await Promise.all(all.map(async (h) => (await h).close().catch(() => undefined)));
  }
}
