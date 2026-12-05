import {
  FuzzySuggestModal,
  ItemView,
  Keymap,
  Menu,
  Modal,
  Notice,
  Setting,
  TFile,
  WorkspaceLeaf,
  normalizePath,
  sanitizeHTMLToDom,
  type FuzzyMatch,
} from "obsidian";
import * as maplibregl from "maplibre-gl";
import { type Map as MlMap, type MapMouseEvent } from "maplibre-gl";
import type GolarionMapPlugin from "./main";
import {
  createGolarionMap,
  loadSearchIndex,
  parseWikiPopup,
  searchEntriesForEra,
  wikiLocationAt,
  WikiTexts,
  WIKI_LOCATION_LAYERS,
  type SearchEntry,
  type SearchPlace,
} from "./map/golarionMap";
import { applyEra, BUILT_IN, eraById, eraForYear, loadTimeline, present, type Era, type Timeline } from "./map/timeline";
import { TimeSlider } from "./map/timeSlider";
import { PinLayer } from "./map/pinLayer";
import type { NotePin } from "./notes/pins";
import type { Geometry } from "geojson";
import { locationUrl, markdownLink, noteUrl, type MapTarget } from "./links";

export const VIEW_TYPE = "golarion-map-view";

export class GolarionMapView extends ItemView {
  map: MlMap | undefined;
  private pins: PinLayer | undefined;
  private pinData = new Map<string, NotePin>();
  private wikiTexts: WikiTexts | undefined;
  private searchIndex: Promise<SearchPlace[]> | undefined;
  private timeline: Timeline = BUILT_IN;
  private era: Era = present(BUILT_IN);
  private slider: TimeSlider | undefined;
  private editMode = false;
  private editAction: HTMLElement | undefined;
  private noteLeaf: WorkspaceLeaf | undefined;
  private pending: MapTarget | undefined;
  private ready: Promise<void> | undefined;
  private popup: maplibregl.Popup | undefined;
  private saveViewTimer: number | undefined;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: GolarionMapPlugin,
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE;
  }
  getDisplayText(): string {
    return "Golarion map";
  }
  getIcon(): string {
    return "map";
  }

  async onOpen(): Promise<void> {
    this.addAction("search", "Search places", () => this.openSearch());
    this.editAction = this.addAction("pencil", "Edit pins (drag to move, click map to add)", () => this.setEditMode(!this.editMode));
    this.addAction("link", "Copy link to this view", () => this.copyViewLink());
    this.ready = this.build();
    await this.ready;
  }

  async onClose(): Promise<void> {
    this.teardown();
  }

  /** Rebuilds the map, e.g. after the data source changed in settings. */
  async reload(): Promise<void> {
    this.teardown();
    this.ready = this.build();
    await this.ready;
  }

  private teardown(): void {
    window.clearTimeout(this.saveViewTimer);
    this.pins?.destroy();
    this.pins = undefined;
    this.map?.remove();
    this.map = undefined;
  }

  private async build(): Promise<void> {
    const root = this.contentEl;
    root.empty();
    root.addClass("gm-view");
    const container = root.createDiv({ cls: "gm-map" });
    const loading = root.createDiv({ cls: "gm-loading", text: "Unrolling the map of Golarion…" });

    let map: MlMap;
    try {
      const backend = await this.plugin.ensureProtocols();
      const v = this.plugin.settings.lastView;
      map = await createGolarionMap(container, backend, { center: [v.lng, v.lat], zoom: v.zoom });
      this.wikiTexts = new WikiTexts(backend);
      this.searchIndex = loadSearchIndex(backend).catch((e) => {
        console.warn("[golarion-map] search index unavailable", e);
        return [];
      });
      this.timeline = await loadTimeline(backend).catch(() => BUILT_IN);
    } catch (e) {
      loading.remove();
      this.showError(e);
      return;
    }
    this.map = map;
    map.once("load", () => loading.remove());

    // The timeline: start in the era of a pending link, else the last one used.
    const year = this.pending?.year ?? this.plugin.settings.lastYear;
    this.era = year == null ? present(this.timeline) : eraForYear(this.timeline, year);
    applyEra(map, this.era);
    this.slider = new TimeSlider(this.timeline, this.era, (era) => this.setEra(era));
    map.addControl(this.slider, "top-left");
    // Obsidian panes resize without a window resize event.
    this.registerEvent(this.app.workspace.on("resize", () => this.map?.resize()));

    this.pins = new PinLayer(map, {
      onOpen: (pin, ev) => void this.openNote(this.pinData.get(pin.id)?.file, ev),
      onMenu: (pin, ev) => this.pinMenu(pin.id, ev),
      onHover: (pin, ev, el) =>
        this.app.workspace.trigger("hover-link", {
          event: ev,
          source: VIEW_TYPE,
          hoverParent: this,
          targetEl: el,
          linktext: pin.id,
          sourcePath: "",
        }),
      onMove: (pin, lng, lat) => {
        const file = this.pinData.get(pin.id)?.file;
        if (file) void this.plugin.pinStore.setLocation(file, lat, lng);
      },
    });
    this.pins.setEditable(this.editMode);
    this.refreshPins();

    map.on("moveend", () => {
      window.clearTimeout(this.saveViewTimer);
      this.saveViewTimer = window.setTimeout(() => {
        const c = map.getCenter();
        this.plugin.settings.lastView = { lng: c.lng, lat: c.lat, zoom: map.getZoom() };
        void this.plugin.saveSettings();
      }, 800);
    });

    map.on("contextmenu", (e) => this.mapMenu(e));
    map.on("click", (e) => this.onMapClick(e));
    for (const layer of WIKI_LOCATION_LAYERS) {
      map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
    }

    if (this.pending) {
      const t = this.pending;
      this.pending = undefined;
      map.once("load", () => this.goTo(t));
    }
  }

  // ---------------------------------------------------------- timeline

  /** Shows the map as it was in `era` and remembers the choice. */
  setEra(era: Era): void {
    this.era = era;
    if (this.map) applyEra(this.map, era);
    this.slider?.set(era);
    const isNow = era.id === present(this.timeline).id;
    this.plugin.settings.lastYear = isNow ? null : era.year;
    void this.plugin.saveSettings();
  }

  /** The year to put in links, or undefined for the present day. */
  linkYear(): number | undefined {
    return this.era.id === present(this.timeline).id ? undefined : this.era.year;
  }

  currentEra(): Era {
    return this.era;
  }

  eras(): Era[] {
    return this.timeline.eras;
  }

  setEraById(id: number): void {
    this.setEra(eraById(this.timeline, id));
  }

  eraLabel(id: number): string {
    return eraById(this.timeline, id).label;
  }

  private showError(e: unknown): void {
    const box = this.contentEl.createDiv({ cls: "gm-error" });
    box.createEl("h3", { text: "The map could not be loaded" });
    box.createEl("p", { text: e instanceof Error ? e.message : String(e) });
    box.createEl("p", {
      text: "Check your connection, or pick another map source in the plugin settings.",
    });
    const btns = box.createDiv({ cls: "gm-error-buttons" });
    btns.createEl("button", { text: "Try again", cls: "mod-cta" }).onclick = () => void this.reload();
    btns.createEl("button", { text: "Open settings" }).onclick = () => this.plugin.openSettings();
    console.error("[golarion-map]", e);
  }

  // ---------------------------------------------------------------- pins

  refreshPins(): void {
    if (!this.pins) return;
    const all = this.plugin.pinStore.all();
    this.pinData = new Map(all.map((p) => [p.id, p]));
    this.pins.setPins(all);
  }

  setEditMode(on: boolean): void {
    this.editMode = on;
    this.pins?.setEditable(on);
    this.contentEl.toggleClass("gm-editing", on);
    this.editAction?.toggleClass("is-active", on);
    new Notice(on ? "Editing pins: drag to move, click or right-click the map to add." : "Pin editing off.", 2500);
  }

  private async openNote(file: TFile | undefined, ev?: MouseEvent): Promise<void> {
    if (!file) return;
    let leaf: WorkspaceLeaf;
    if (ev && Keymap.isModEvent(ev)) leaf = this.app.workspace.getLeaf(Keymap.isModEvent(ev));
    else if (this.noteLeaf && this.noteLeaf.view?.getViewType() === "markdown" && this.noteLeaf !== this.leaf)
      leaf = this.noteLeaf;
    else leaf = this.app.workspace.getLeaf("tab");
    this.noteLeaf = leaf;
    await leaf.openFile(file);
  }

  private pinMenu(id: string, ev: MouseEvent): void {
    const pin = this.pinData.get(id);
    if (!pin) return;
    const menu = new Menu();
    menu.addItem((i) => i.setTitle("Open note").setIcon("file-text").onClick(() => void this.openNote(pin.file)));
    menu.addItem((i) =>
      i.setTitle("Open in new tab").setIcon("file-plus").onClick(() => void this.app.workspace.getLeaf("tab").openFile(pin.file)),
    );
    menu.addSeparator();
    menu.addItem((i) =>
      i.setTitle("Copy link to this pin").setIcon("link").onClick(() => this.copy(markdownLink(pin.name, noteUrl(pin.file.path)))),
    );
    menu.addItem((i) =>
      i.setTitle("Zoom here and remember zoom").setIcon("zoom-in").onClick(async () => {
        const z = Math.max(this.map?.getZoom() ?? 0, this.plugin.settings.defaultJumpZoom);
        this.map?.flyTo({ center: [pin.lng, pin.lat], zoom: z });
        await this.plugin.pinStore.setLocation(pin.file, pin.lat, pin.lng, z);
      }),
    );
    menu.addItem((i) => i.setTitle("Pin colour…").setIcon("palette").onClick(() => new ColorModal(this.plugin, pin).open()));
    menu.addItem((i) =>
      i.setTitle(this.editMode ? "Stop moving pins" : "Move pins…").setIcon("move").onClick(() => this.setEditMode(!this.editMode)),
    );
    menu.addSeparator();
    menu.addItem((i) =>
      i
        .setTitle("Remove from map")
        .setIcon("map-pin-off")
        .setWarning(true)
        .onClick(async () => {
          await this.plugin.pinStore.remove(pin.file);
          new Notice(`${pin.name} is no longer pinned (the note is kept).`);
        }),
    );
    menu.showAtMouseEvent(ev);
  }

  // ---------------------------------------------------------- map clicks

  private onMapClick(e: MapMouseEvent): void {
    if (!this.map) return;
    const feature = wikiLocationAt(this.map, e.point);
    if (feature) {
      void this.showWikiPopup(Number(feature.properties.fid), e.lngLat, feature.geometry);
      return;
    }
    if (this.editMode) this.mapMenu(e);
  }

  private mapMenu(e: MapMouseEvent): void {
    const { lng, lat } = e.lngLat;
    const zoom = Math.max(this.map?.getZoom() ?? 0, 6);
    const menu = new Menu();
    menu.addItem((i) => i.setTitle("New note here…").setIcon("file-plus").onClick(() => this.newNoteAt(lat, lng)));
    menu.addItem((i) =>
      i.setTitle("Pin an existing note here…").setIcon("map-pin").onClick(() =>
        new NotePicker(this.plugin, async (file) => {
          await this.plugin.pinStore.setLocation(file, lat, lng);
          new Notice(`Pinned ${file.basename}.`);
        }).open(),
      ),
    );
    const recent = this.plugin.lastMarkdownFile();
    if (recent)
      menu.addItem((i) =>
        i.setTitle(`Pin "${recent.basename}" here`).setIcon("map-pin").onClick(async () => {
          await this.plugin.pinStore.setLocation(recent, lat, lng);
          new Notice(`Pinned ${recent.basename}.`);
        }),
      );
    menu.addSeparator();
    menu.addItem((i) =>
      i.setTitle("Copy link to this spot").setIcon("link").onClick(() => this.copy(markdownLink("Map", locationUrl(lat, lng, zoom, this.linkYear())))),
    );
    menu.addItem((i) =>
      i.setTitle(this.editMode ? "Stop editing pins" : "Edit pins").setIcon("pencil").onClick(() => this.setEditMode(!this.editMode)),
    );
    menu.showAtMouseEvent(e.originalEvent);
  }

  private async showWikiPopup(fid: number, at: maplibregl.LngLat, geometry: Geometry): Promise<void> {
    if (!this.map || !this.wikiTexts) return;
    const html = await this.wikiTexts.get(fid);
    if (!html) return;
    let coords: [number, number] = [at.lng, at.lat];
    if (geometry.type === "Point") coords = geometry.coordinates as [number, number];
    else if (geometry.type === "MultiPoint")
      coords = (geometry.coordinates as [number, number][]).reduce((a, b) =>
        at.distanceTo(new maplibregl.LngLat(...a)) <= at.distanceTo(new maplibregl.LngLat(...b)) ? a : b,
      );
    while (Math.abs(at.lng - coords[0]) > 180) coords = [coords[0] + (at.lng > coords[0] ? 360 : -360), coords[1]];

    const { title, url } = parseWikiPopup(html);
    const el = createDiv({ cls: "gm-wiki-popup" });
    el.appendChild(sanitizeHTMLToDom(html));
    el.querySelectorAll("a").forEach((a) => a.setAttr("target", "_blank"));
    const actions = el.createDiv({ cls: "gm-popup-actions" });
    const existing = title ? this.app.metadataCache.getFirstLinkpathDest(title, "") : null;
    if (existing) {
      actions.createEl("button", { text: `Open "${existing.basename}"`, cls: "mod-cta" }).onclick = () => void this.openNote(existing);
      if (!this.plugin.pinStore.pinFor(existing))
        actions.createEl("button", { text: "Pin it here" }).onclick = async () => {
          await this.plugin.pinStore.setLocation(existing, coords[1], coords[0]);
          this.popup?.remove();
        };
    } else {
      actions.createEl("button", { text: "Make a note for this place", cls: "mod-cta" }).onclick = () => {
        this.popup?.remove();
        void this.createPlaceNote(title ?? "New place", coords[1], coords[0], url);
      };
    }
    actions.createEl("button", { text: "Copy link" }).onclick = () =>
      this.copy(markdownLink(title ?? "Map", locationUrl(coords[1], coords[0], Math.max(this.map?.getZoom() ?? 0, 8), this.linkYear())));

    this.popup?.remove();
    this.popup = new maplibregl.Popup({ maxWidth: "340px" }).setLngLat(coords).setDOMContent(el).addTo(this.map);
  }

  // ---------------------------------------------------------- notes

  private newNoteAt(lat: number, lng: number): void {
    new NameModal(this.plugin, "New place note", "Name of the place", (name) => void this.createPlaceNote(name, lat, lng)).open();
  }

  async createPlaceNote(name: string, lat: number, lng: number, wikiUrl?: string): Promise<void> {
    const folder = this.plugin.settings.newNoteFolder;
    if (folder && !this.app.vault.getAbstractFileByPath(normalizePath(folder))) await this.app.vault.createFolder(normalizePath(folder));
    const safe = name.replace(/[\\/:*?"<>|#^[\]]/g, "").trim() || "New place";
    let path = normalizePath(`${folder ? folder + "/" : ""}${safe}.md`);
    for (let n = 2; this.app.vault.getAbstractFileByPath(path); n++) path = normalizePath(`${folder ? folder + "/" : ""}${safe} ${n}.md`);
    const body = wikiUrl ? `\n[${name} on PathfinderWiki](${wikiUrl})\n` : "\n";
    const file = await this.app.vault.create(path, body);
    await this.plugin.pinStore.setLocation(file, lat, lng);
    await this.openNote(file);
    new Notice(`Created and pinned ${file.basename}.`);
  }

  // ---------------------------------------------------------- navigation

  /** Flies to a link target; waits for the map if it is still loading. */
  async goTo(t: MapTarget): Promise<void> {
    if (!this.map) {
      this.pending = t;
      await this.ready;
      return;
    }
    const map = this.map;
    if (!map.loaded()) {
      map.once("load", () => void this.goTo(t));
      return;
    }
    if (t.year !== undefined) this.setEra(eraForYear(this.timeline, t.year));
    let lat = t.lat;
    let lng = t.lng;
    let zoom = t.zoom;
    let pinId: string | undefined;
    if (t.note) {
      const file = this.app.metadataCache.getFirstLinkpathDest(t.note, "");
      const pin = file ? this.plugin.pinStore.pinFor(file) : undefined;
      if (!pin) {
        new Notice(file ? `${file.basename} is not pinned on the map yet.` : `No note called ${t.note}.`);
        if (lat === undefined) return;
      } else {
        lat = pin.lat;
        lng = pin.lng;
        zoom ??= pin.zoom;
        pinId = pin.id;
      }
    }
    if (lat === undefined || lng === undefined) return;
    map.flyTo({ center: [lng, lat], zoom: zoom ?? this.plugin.settings.defaultJumpZoom, speed: 1.6 });
    if (pinId) map.once("moveend", () => this.pins?.flash(pinId!));
    else this.dropBeacon(lng, lat);
  }

  /** A short-lived ring marking a linked spot that has no pin. */
  private dropBeacon(lng: number, lat: number): void {
    if (!this.map) return;
    const el = createDiv({ cls: "gm-beacon" });
    const m = new maplibregl.Marker({ element: el }).setLngLat([lng, lat]).addTo(this.map);
    window.setTimeout(() => m.remove(), 6000);
  }

  centerAndZoom(): { lat: number; lng: number; zoom: number } | undefined {
    if (!this.map) return undefined;
    const c = this.map.getCenter();
    return { lat: c.lat, lng: c.lng, zoom: this.map.getZoom() };
  }

  private copyViewLink(): void {
    const v = this.centerAndZoom();
    if (v) this.copy(markdownLink("Map", locationUrl(v.lat, v.lng, v.zoom, this.linkYear())));
  }

  private copy(text: string): void {
    void navigator.clipboard.writeText(text).then(() => new Notice("Map link copied."));
  }

  async openSearch(): Promise<void> {
    const places = (await this.searchIndex) ?? [];
    new SearchModal(this, [...this.pinData.values()], searchEntriesForEra(places, this.era.id)).open();
  }

  fitBox(bbox: [number, number, number, number]): void {
    this.map?.fitBounds(
      [
        [bbox[0], bbox[1]],
        [bbox[2], bbox[3]],
      ],
      { padding: 60, maxZoom: 11, duration: 1600 },
    );
  }
}

// ------------------------------------------------------------------ modals

type SearchItem = { kind: "pin"; pin: NotePin } | { kind: "wiki"; entry: SearchEntry };

class SearchModal extends FuzzySuggestModal<SearchItem> {
  private items: SearchItem[];
  constructor(
    private readonly view: GolarionMapView,
    pins: NotePin[],
    official: SearchEntry[],
  ) {
    super(view.app);
    this.items = [...pins.map((pin) => ({ kind: "pin" as const, pin })), ...official.map((entry) => ({ kind: "wiki" as const, entry }))];
    this.setPlaceholder("Search your pins and the PathfinderWiki map…");
  }
  getItems(): SearchItem[] {
    return this.items;
  }
  getItemText(i: SearchItem): string {
    return i.kind === "pin" ? i.pin.name : i.entry.label;
  }
  renderSuggestion(m: FuzzyMatch<SearchItem>, el: HTMLElement): void {
    super.renderSuggestion(m, el);
    el.createSpan({
      cls: "gm-suggest-kind",
      text: m.item.kind === "pin" ? "your note" : m.item.entry.category.replace(/[-_]/g, " "),
    });
    if (m.item.kind === "wiki" && m.item.entry.otherEraId !== undefined)
      el.createSpan({ cls: "gm-suggest-era", text: `⏳ ${this.view.eraLabel(m.item.entry.otherEraId)}` });
  }
  onChooseItem(i: SearchItem): void {
    if (i.kind === "pin") void this.view.goTo({ note: i.pin.file.path });
    else {
      // A place from another era: show the map as it was then.
      if (i.entry.otherEraId !== undefined) this.view.setEraById(i.entry.otherEraId);
      if (i.entry.isPoint) void this.view.goTo({ lng: i.entry.bbox[0], lat: i.entry.bbox[1] });
      else this.view.fitBox(i.entry.bbox);
    }
  }
}

class NotePicker extends FuzzySuggestModal<TFile> {
  constructor(
    plugin: GolarionMapPlugin,
    private readonly choose: (f: TFile) => void,
  ) {
    super(plugin.app);
    this.setPlaceholder("Which note should be pinned here?");
  }
  getItems(): TFile[] {
    return this.app.vault.getMarkdownFiles();
  }
  getItemText(f: TFile): string {
    return f.path.replace(/\.md$/, "");
  }
  onChooseItem(f: TFile): void {
    this.choose(f);
  }
}

class NameModal extends Modal {
  constructor(
    plugin: GolarionMapPlugin,
    private readonly heading: string,
    private readonly label: string,
    private readonly done: (name: string) => void,
  ) {
    super(plugin.app);
  }
  onOpen(): void {
    this.setTitle(this.heading);
    let value = "";
    const submit = () => {
      if (!value.trim()) return;
      this.close();
      this.done(value.trim());
    };
    new Setting(this.contentEl).setName(this.label).addText((t) => {
      t.onChange((v) => (value = v));
      t.inputEl.addEventListener("keydown", (e) => e.key === "Enter" && submit());
      window.setTimeout(() => t.inputEl.focus(), 0);
    });
    new Setting(this.contentEl).addButton((b) => b.setButtonText("Create").setCta().onClick(submit));
  }
}

const SWATCHES = ["#d4a017", "#c0392b", "#2e86c1", "#27ae60", "#8e44ad", "#e67e22", "#16a085", "#7f8c8d"];

class ColorModal extends Modal {
  constructor(
    private readonly plugin: GolarionMapPlugin,
    private readonly pin: NotePin,
  ) {
    super(plugin.app);
  }
  onOpen(): void {
    this.setTitle(`Pin colour: ${this.pin.name}`);
    const row = this.contentEl.createDiv({ cls: "gm-swatches" });
    const pick = async (c: string | undefined) => {
      await this.plugin.pinStore.setColor(this.pin.file, c);
      this.close();
    };
    for (const c of SWATCHES) {
      const b = row.createEl("button", { cls: "gm-swatch", attr: { "aria-label": c } });
      b.style.setProperty("--gm-swatch", c);
      b.onclick = () => void pick(c);
    }
    new Setting(this.contentEl)
      .setName("Custom colour")
      .addColorPicker((cp) => cp.setValue(this.pin.color ?? SWATCHES[0]).onChange((v) => void this.plugin.pinStore.setColor(this.pin.file, v)))
      .addButton((b) => b.setButtonText("Use theme accent").onClick(() => void pick(undefined)));
  }
}
