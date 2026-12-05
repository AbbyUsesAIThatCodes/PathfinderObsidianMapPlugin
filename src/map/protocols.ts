// Connects MapLibre to a DataBackend through two custom URL schemes:
//
//   pmtiles://golarion/{z}/{x}/{y}   vector tiles, read from the PMTiles chunks
//   golarion://<path>                any other file (sprites, fonts, ...)
//
// MapLibre runs custom-protocol handlers on the main thread, so they can use
// Obsidian's requestUrl or Node's fs.
//
// ChunkedSource and the decompression/missing-tile handling are adapted from
// the PathfinderWiki map frontend (github.com/pf-wikis/mapping, CC BY-NC-SA 4.0):
// frontend/src/pm/SplitPmtilesSource.ts, PmTilesProtocol.ts, PmTilesDecompress.ts.

import { addProtocol, removeProtocol, type AddProtocolResponseData } from "maplibre-gl";
import { Compression, PMTiles, Protocol, type DecompressFunc, type RangeResponse, type Source } from "pmtiles";
import { decompressSync, inflateSync } from "fflate";
import type { ChunkInfo, DataBackend } from "../data/backend";

export const TILE_SOURCE_KEY = "golarion";

/** Presents the numbered golarion-N.pmtiles chunks as one PMTiles archive. */
class ChunkedSource implements Source {
  private readonly starts: number[] = [0];
  private readonly total: number;

  constructor(
    private readonly backend: DataBackend,
    private readonly chunks: ChunkInfo[],
  ) {
    for (const c of chunks) this.starts.push(this.starts[this.starts.length - 1] + c.size);
    this.total = this.starts[this.starts.length - 1];
  }

  getKey(): string {
    return TILE_SOURCE_KEY;
  }

  private chunkIndex(offset: number): number {
    let lo = 0;
    let hi = this.chunks.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (this.starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    if (length === 0) return { data: new ArrayBuffer(0) };
    // PMTiles reads the header with a fixed 16 KB request; clamp at the end.
    length = Math.min(length, this.total - offset);
    if (offset < 0 || length <= 0) throw new Error(`PMTiles range ${offset}+${length} is outside the archive`);

    const out = new Uint8Array(length);
    let written = 0;
    while (written < length) {
      const pos = offset + written;
      const i = this.chunkIndex(pos);
      const take = Math.min(length - written, this.starts[i + 1] - pos);
      const bytes = new Uint8Array(await this.backend.readRange(this.chunks[i].name, pos - this.starts[i], take));
      if (bytes.byteLength !== take) throw new Error(`${this.chunks[i].name}: got ${bytes.byteLength} bytes, wanted ${take}`);
      out.set(bytes, written);
      written += take;
    }
    return { data: out.buffer };
  }
}

const copy = (u: Uint8Array): ArrayBuffer => u.slice().buffer;

/** Tile payloads use raw DEFLATE (reported as "unknown"); directories are gzip. */
const decompress: DecompressFunc = async (buf, compression) => {
  if (compression === Compression.Unknown) return copy(inflateSync(new Uint8Array(buf)));
  if (compression === Compression.None) return buf;
  if (compression === Compression.Gzip) return copy(decompressSync(new Uint8Array(buf)));
  throw new Error(`Unsupported PMTiles compression ${compression}`);
};

// MapLibre only falls back to a parent tile for sparse sources on a 404.
const missingTile = Object.assign(new Error("Tile not found"), { status: 404 });

let registered = false;

/** (Re)points both URL schemes at `backend`. Call before creating maps. */
export async function registerProtocols(backend: DataBackend): Promise<void> {
  const manifest = await backend.manifest();
  const pm = new Protocol({ errorOnMissingTile: false });
  pm.add(new PMTiles(new ChunkedSource(backend, manifest.chunks), undefined, decompress));

  unregisterProtocols();
  addProtocol("pmtiles", async (params, abort) => {
    const res = await pm.tilev4(params, abort);
    const data = res.data as AddProtocolResponseData;
    if (params.type === "arrayBuffer" && (data == null || (data as ArrayBuffer).byteLength === 0)) throw missingTile;
    return { ...res, data };
  });
  addProtocol("golarion", async (params) => {
    const path = params.url.replace(/^golarion:\/\//, "").split("?")[0];
    const buf = await backend.readFile(decodeURIComponent(path));
    if (params.type === "json") return { data: JSON.parse(new TextDecoder().decode(buf)) };
    if (params.type === "string") return { data: new TextDecoder().decode(buf) };
    return { data: buf };
  });
  registered = true;
}

export function unregisterProtocols(): void {
  if (!registered) return;
  removeProtocol("pmtiles");
  removeProtocol("golarion");
  registered = false;
}
