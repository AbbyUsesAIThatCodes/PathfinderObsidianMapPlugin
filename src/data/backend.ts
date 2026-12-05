// Where the map's files come from. Everything the map needs (style.json, the
// PMTiles chunks, sprites, fonts, popup texts, search index) is addressed by a
// path relative to one "data root", and a backend knows how to read it.
//
//  - HttpBackend: the official site (map.pathfinderwiki.com) or a self-hosted
//    copy served by server/serve.mjs.
//  - LocalBackend (src/data/localBackend.ts): an offline copy on disk, read
//    with Node's fs on desktop. It lives in its own file because it needs Node.

export interface ChunkInfo {
  name: string;
  size: number;
}

/** Describes one build of the map data. Offline copies and the tile server
 *  store this as manifest.json; for the official site it is worked out. */
export interface MapManifest {
  version: string;
  chunks: ChunkInfo[];
  downloadedAt?: string;
}

export interface DataBackend {
  /** Short human-readable description, shown in settings and errors. */
  readonly label: string;
  manifest(): Promise<MapManifest>;
  readFile(path: string): Promise<ArrayBuffer>;
  readRange(path: string, offset: number, length: number): Promise<ArrayBuffer>;
  /** Only for the official website: its front page, which names the app's
   *  JavaScript bundle (where the timeline's eras are defined). */
  readSitePage?(path: string): Promise<string | undefined>;
}

export class NotFoundError extends Error {
  status = 404;
}

/** Minimal HTTP client, so the same code can use Obsidian's requestUrl (which
 *  is not limited by CORS) inside the app, and fetch() in the dev harness. */
export type HttpRequest = (
  url: string,
  init: { method?: "GET" | "HEAD"; range?: [offset: number, length: number] },
) => Promise<{ status: number; body: ArrayBuffer; headers: Record<string, string> }>;

export const fetchHttp: HttpRequest = async (url, init) => {
  const headers: Record<string, string> = {};
  if (init.range) headers["Range"] = `bytes=${init.range[0]}-${init.range[0] + init.range[1] - 1}`;
  const res = await fetch(url, { method: init.method ?? "GET", headers });
  const out: Record<string, string> = {};
  res.headers.forEach((v, k) => (out[k.toLowerCase()] = v));
  return { status: res.status, body: init.method === "HEAD" ? new ArrayBuffer(0) : await res.arrayBuffer(), headers: out };
};

export const OFFICIAL_ROOT = "https://map.pathfinderwiki.com";

function header(headers: Record<string, string>, name: string): string | undefined {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? headers[key] : undefined;
}

/**
 * Reads map data over HTTP.
 *
 * `root` is either the official site, whose current build lives under
 * `<root>/<version>/` (version from `<root>/latest.json`), or any server that
 * serves a folder containing manifest.json (see server/serve.mjs).
 */
export class HttpBackend implements DataBackend {
  readonly label: string;
  private base: string | undefined;
  private manifestPromise: Promise<MapManifest> | undefined;

  constructor(
    private readonly root: string,
    private readonly http: HttpRequest = fetchHttp,
  ) {
    this.root = root.replace(/\/+$/, "");
    this.label = this.root;
  }

  manifest(): Promise<MapManifest> {
    this.manifestPromise ??= this.loadManifest().catch((e) => {
      this.manifestPromise = undefined;
      throw e;
    });
    return this.manifestPromise;
  }

  private async loadManifest(): Promise<MapManifest> {
    // 1. A self-hosted copy announces itself with manifest.json.
    const own = await this.http(`${this.root}/manifest.json`, {}).catch(() => undefined);
    if (own && own.status === 200) {
      try {
        const m = JSON.parse(new TextDecoder().decode(own.body)) as MapManifest;
        if (m.version && Array.isArray(m.chunks)) {
          this.base = this.root;
          return m;
        }
      } catch {
        /* not ours, fall through */
      }
    }

    // 2. The official site: find the current build, then the chunk sizes.
    const latest = await this.http(`${this.root}/latest.json`, {});
    if (latest.status !== 200)
      throw new Error(`${this.root} has neither manifest.json nor latest.json (HTTP ${latest.status})`);
    const version = String(JSON.parse(new TextDecoder().decode(latest.body)));
    this.base = `${this.root}/${version}`;
    const chunks: ChunkInfo[] = [];
    for (let i = 0; i < 64; i++) {
      const name = `golarion-${i}.pmtiles`;
      const res = await this.http(`${this.base}/${name}`, { method: "HEAD" });
      if (res.status === 404) break;
      const size = Number(header(res.headers, "content-length"));
      if (res.status !== 200 || !Number.isFinite(size) || size <= 0)
        throw new Error(`Could not read the size of ${name} (HTTP ${res.status})`);
      chunks.push({ name, size });
    }
    if (chunks.length === 0) throw new Error(`No map tiles found under ${this.base}`);
    return { version, chunks };
  }

  private async url(path: string): Promise<string> {
    await this.manifest();
    return `${this.base}/${path}`;
  }

  async readSitePage(path: string): Promise<string | undefined> {
    const res = await this.http(`${this.root}/${path.replace(/^\/+/, "")}`, {}).catch(() => undefined);
    return res && res.status === 200 ? new TextDecoder().decode(res.body) : undefined;
  }

  async readFile(path: string): Promise<ArrayBuffer> {
    const res = await this.http(await this.url(path), {});
    if (res.status === 404) throw new NotFoundError(`${path} not found`);
    if (res.status !== 200) throw new Error(`HTTP ${res.status} for ${path}`);
    return res.body;
  }

  async readRange(path: string, offset: number, length: number): Promise<ArrayBuffer> {
    const res = await this.http(await this.url(path), { range: [offset, length] });
    if (res.status === 206) return res.body;
    if (res.status === 200) return res.body.slice(offset, offset + length); // server ignored Range
    throw new Error(`HTTP ${res.status} reading ${path} bytes ${offset}+${length}`);
  }
}

export async function readJson<T>(backend: DataBackend, path: string): Promise<T> {
  return JSON.parse(new TextDecoder().decode(await backend.readFile(path))) as T;
}
