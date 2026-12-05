import { FuzzySuggestModal, MarkdownView, type FuzzyMatch, Notice, Platform, Plugin, TFile, debounce, requestUrl, type Editor } from "obsidian";
import { eraForYear, type Era } from "./map/timeline";
import { HttpBackend, OFFICIAL_ROOT, type DataBackend, type HttpRequest } from "./data/backend";
import { registerProtocols, unregisterProtocols } from "./map/protocols";
import { PinStore } from "./notes/pins";
import { locationUrl, markdownLink, noteUrl, parseTarget, PROTOCOL_ACTION, type MapTarget } from "./links";
import { DEFAULT_SETTINGS, GolarionMapSettingTab, type GolarionMapSettings } from "./settings";
import { GolarionMapView, VIEW_TYPE } from "./view";

/** Obsidian's requestUrl is not subject to CORS, unlike fetch() in the app. */
const obsidianHttp: HttpRequest = async (url, init) => {
  const headers: Record<string, string> = {};
  if (init.range) headers["Range"] = `bytes=${init.range[0]}-${init.range[0] + init.range[1] - 1}`;
  const res = await requestUrl({ url, method: init.method ?? "GET", headers, throw: false });
  return {
    status: res.status,
    body: init.method === "HEAD" || res.status >= 400 ? new ArrayBuffer(0) : res.arrayBuffer,
    headers: res.headers,
  };
};

export default class GolarionMapPlugin extends Plugin {
  declare settings: GolarionMapSettings;
  pinStore!: PinStore;
  download: { cancelled: boolean } | undefined;
  private backendPromise: Promise<DataBackend> | undefined;
  private backend: DataBackend | undefined;
  private lastFile: TFile | undefined;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.pinStore = new PinStore(this.app, () => this.settings.frontmatterKey);

    this.registerView(VIEW_TYPE, (leaf) => new GolarionMapView(leaf, this));
    this.registerHoverLinkSource(VIEW_TYPE, { display: "Golarion map", defaultMod: false });
    this.addSettingTab(new GolarionMapSettingTab(this.app, this));
    this.addRibbonIcon("map", "Open the Golarion map", () => void this.openMap());

    this.registerObsidianProtocolHandler(PROTOCOL_ACTION, (params) => {
      const target = parseTarget(params as unknown as Record<string, string>);
      void this.openMap(target);
    });

    this.addCommands();

    // Keep pins in step with frontmatter edits, renames and deletions.
    const refresh = debounce(() => this.refreshPins(), 300, true);
    this.registerEvent(this.app.metadataCache.on("changed", refresh));
    this.registerEvent(this.app.metadataCache.on("resolved", refresh));
    this.registerEvent(this.app.vault.on("rename", refresh));
    this.registerEvent(this.app.vault.on("delete", refresh));
    this.registerEvent(
      this.app.workspace.on("file-open", (f) => {
        if (f && f.extension === "md") this.lastFile = f;
      }),
    );
  }

  onunload(): void {
    this.cancelDownload();
    unregisterProtocols();
    void this.closeBackend();
  }

  private addCommands(): void {
    this.addCommand({ id: "open-map", name: "Open map", callback: () => void this.openMap() });

    this.addCommand({
      id: "search-map",
      name: "Search places on the map",
      callback: async () => (await this.openMap())?.openSearch(),
    });

    this.addCommand({
      id: "show-note-on-map",
      name: "Show this note on the map",
      checkCallback: (checking) => {
        const f = this.app.workspace.getActiveFile();
        const pin = f && this.pinStore.pinFor(f);
        if (!pin) return false;
        if (!checking) void this.openMap({ note: pin.file.path });
        return true;
      },
    });

    this.addCommand({
      id: "pin-note-at-center",
      name: "Pin this note at the centre of the map",
      checkCallback: (checking) => {
        const f = this.app.workspace.getActiveFile();
        const view = this.mapView();
        const at = view?.centerAndZoom();
        if (!f || f.extension !== "md" || !at) return false;
        if (!checking)
          void this.pinStore.setLocation(f, at.lat, at.lng).then(() => new Notice(`Pinned ${f.basename} at the map's centre.`));
        return true;
      },
    });

    this.addCommand({
      id: "insert-view-link",
      name: "Insert link to the current map view",
      editorCallback: (editor: Editor) => {
        const view = this.mapView();
        const at = view?.centerAndZoom() ?? this.settings.lastView;
        const year = view ? view.linkYear() : (this.settings.lastYear ?? undefined);
        const text = editor.getSelection() || (year ? `Map (${year} AR)` : "Map");
        editor.replaceSelection(markdownLink(text, locationUrl(at.lat, at.lng, at.zoom, year)));
      },
    });

    this.addCommand({
      id: "copy-note-pin-link",
      name: "Copy map link for this note's pin",
      checkCallback: (checking) => {
        const f = this.app.workspace.getActiveFile();
        const pin = f && this.pinStore.pinFor(f);
        if (!pin) return false;
        if (!checking)
          void navigator.clipboard
            .writeText(markdownLink(pin.name, noteUrl(pin.file.path)))
            .then(() => new Notice("Map link copied."));
        return true;
      },
    });

    this.addCommand({
      id: "set-year",
      name: "Show the map in another year…",
      callback: async () => {
        const view = await this.openMap();
        if (view) new EraPicker(this, view.eras(), (era) => view.setEra(era)).open();
      },
    });

    this.addCommand({
      id: "toggle-edit",
      name: "Toggle pin editing",
      checkCallback: (checking) => {
        const view = this.mapView();
        if (!view) return false;
        if (!checking) view.setEditMode(!view.contentEl.hasClass("gm-editing"));
        return true;
      },
    });

    if (Platform.isDesktopApp)
      this.addCommand({ id: "download-offline", name: "Download or update the offline map", callback: () => void this.downloadOffline() });
  }

  // ------------------------------------------------------------ views

  mapView(): GolarionMapView | undefined {
    const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    return leaf?.view instanceof GolarionMapView ? leaf.view : undefined;
  }

  async openMap(target?: MapTarget): Promise<GolarionMapView | undefined> {
    let leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await this.app.workspace.revealLeaf(leaf);
    const view = leaf.view instanceof GolarionMapView ? leaf.view : undefined;
    if (view && target) await view.goTo(target);
    return view;
  }

  refreshPins(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE))
      if (leaf.view instanceof GolarionMapView) leaf.view.refreshPins();
  }

  lastMarkdownFile(): TFile | undefined {
    const active = this.app.workspace.getActiveViewOfType(MarkdownView)?.file;
    const f = active ?? this.lastFile;
    return f && this.app.vault.getAbstractFileByPath(f.path) ? f : undefined;
  }

  openSettings(): void {
    const setting = (this.app as unknown as { setting?: { open(): void; openTabById(id: string): void } }).setting;
    setting?.open();
    setting?.openTabById(this.manifest.id);
  }

  // ------------------------------------------------------------ data source

  defaultOfflineDir(): string {
    const adapter = this.app.vault.adapter as unknown as { getBasePath?: () => string };
    const base = adapter.getBasePath?.() ?? "";
    // Plain string join: Node's path module is not available on mobile.
    return `${base}/${this.manifest.dir ?? `.obsidian/plugins/${this.manifest.id}`}/mapdata`.replace(/\\/g, "/");
  }

  offlineDir(): string {
    return this.settings.offlineDir || this.defaultOfflineDir();
  }

  private async makeBackend(): Promise<DataBackend> {
    const s = this.settings;
    if (s.source === "offline") {
      if (!Platform.isDesktopApp) throw new Error("Offline copies can only be read on desktop. Use your own server on mobile.");
      const { LocalBackend } = await import("./data/localBackend");
      const dir = this.offlineDir();
      if (!LocalBackend.hasData(dir))
        throw new Error(`There is no offline copy in ${dir} yet. Download one in the plugin settings.`);
      return new LocalBackend(dir);
    }
    if (s.source === "custom") return new HttpBackend(s.customUrl, obsidianHttp);
    return new HttpBackend(OFFICIAL_ROOT, obsidianHttp);
  }

  /** The backend for the current settings, with MapLibre pointed at it. */
  ensureProtocols(): Promise<DataBackend> {
    this.backendPromise ??= (async () => {
      const b = await this.makeBackend();
      await registerProtocols(b);
      this.backend = b;
      return b;
    })().catch((e) => {
      this.backendPromise = undefined;
      throw e;
    });
    return this.backendPromise;
  }

  private async closeBackend(): Promise<void> {
    const b = this.backend as { close?: () => Promise<void> } | undefined;
    this.backend = undefined;
    this.backendPromise = undefined;
    await b?.close?.();
  }

  private async resetSource(): Promise<void> {
    await this.closeBackend();
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE))
      if (leaf.view instanceof GolarionMapView) await leaf.view.reload();
  }

  // ------------------------------------------------------------ offline copy

  async offlineStatus(): Promise<{ version: string; bytes: number; downloadedAt?: string } | undefined> {
    if (!Platform.isDesktopApp) return undefined;
    const { LocalBackend } = await import("./data/localBackend");
    const { folderSize } = await import("./data/download");
    const dir = this.offlineDir();
    if (!LocalBackend.hasData(dir)) return undefined;
    const m = await new LocalBackend(dir).manifest();
    return { version: m.version, bytes: await folderSize(dir), downloadedAt: m.downloadedAt };
  }

  async downloadOffline(): Promise<void> {
    if (this.download) return;
    const { downloadMap } = await import("./data/download");
    const source = new HttpBackend(OFFICIAL_ROOT, obsidianHttp);
    const handle = { cancelled: false };
    this.download = handle;
    const notice = new Notice("Golarion map: starting download…", 0);
    try {
      const latest = await source.manifest();
      const current = await this.offlineStatus().catch(() => undefined);
      if (current?.version === latest.version) {
        notice.setMessage(`Golarion map: your offline copy is already the latest build (${latest.version}).`);
        window.setTimeout(() => notice.hide(), 5000);
        return;
      }
      const m = await downloadMap(
        source,
        this.offlineDir(),
        (p) => notice.setMessage(`Golarion map: ${p.step}\n${Math.floor((p.done / p.total) * 100)}% of ${(p.total / 1048576).toFixed(0)} MB`),
        handle,
        async () => {
          if (this.settings.source === "offline") await this.closeBackend();
        },
      );
      notice.setMessage(`Golarion map: offline copy ready (build ${m.version}).`);
      window.setTimeout(() => notice.hide(), 6000);
      if (this.settings.source !== "offline") {
        this.settings.source = "offline";
        await this.saveSettings();
      }
      await this.resetSource();
    } catch (e) {
      notice.setMessage(`Golarion map: download stopped. ${e instanceof Error ? e.message : String(e)}`);
      window.setTimeout(() => notice.hide(), 8000);
    } finally {
      this.download = undefined;
    }
  }

  cancelDownload(): void {
    if (this.download) this.download.cancelled = true;
  }

  async deleteOffline(): Promise<void> {
    if (this.settings.source === "offline") {
      this.settings.source = "official";
      await this.saveSettings();
    }
    await this.closeBackend();
    const fs = await import("fs");
    await fs.promises.rm(this.offlineDir(), { recursive: true, force: true });
    await fs.promises.rm(`${this.offlineDir()}.partial`, { recursive: true, force: true });
    await this.resetSource();
  }

  // ------------------------------------------------------------ settings

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  /** @param sourceChanged rebuild open maps against the new data source */
  async saveSettings(sourceChanged = false): Promise<void> {
    await this.saveData(this.settings);
    if (sourceChanged) await this.resetSource();
  }
}

class EraPicker extends FuzzySuggestModal<Era> {
  constructor(
    plugin: GolarionMapPlugin,
    private readonly eras: Era[],
    private readonly choose: (e: Era) => void,
  ) {
    super(plugin.app);
    this.setPlaceholder("Pick an era (type a year, e.g. 4710)");
  }
  getItems(): Era[] {
    return [...this.eras].reverse();
  }
  getItemText(e: Era): string {
    return e.label;
  }
  getSuggestions(query: string): FuzzyMatch<Era>[] {
    // A typed year jumps straight to the era that contains it.
    const year = /^\s*(\d{3,5})\s*(ar)?\s*$/i.exec(query);
    if (year) return [{ item: eraForYear({ eras: this.eras, source: "built-in" }, Number(year[1])), match: { score: 0, matches: [] } }];
    return super.getSuggestions(query);
  }
  onChooseItem(e: Era): void {
    this.choose(e);
  }
}
