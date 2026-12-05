import { App, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import type GolarionMapPlugin from "./main";

export type SourceMode = "official" | "offline" | "custom";

export interface GolarionMapSettings {
  source: SourceMode;
  /** Base URL of a self-hosted copy (server/serve.mjs). */
  customUrl: string;
  /** Absolute folder for the offline copy; empty = inside the plugin folder. */
  offlineDir: string;
  frontmatterKey: string;
  newNoteFolder: string;
  defaultJumpZoom: number;
  lastView: { lng: number; lat: number; zoom: number };
  /** Year (AR) the timeline was last set to; null = the present day. */
  lastYear: number | null;
}

export const DEFAULT_SETTINGS: GolarionMapSettings = {
  source: "official",
  customUrl: "http://localhost:8765",
  offlineDir: "",
  frontmatterKey: "golarion",
  newNoteFolder: "",
  defaultJumpZoom: 9,
  lastView: { lng: -23.86, lat: 46.1, zoom: 3.5 },
  lastYear: null,
};

const mb = (n: number) => `${(n / 1024 / 1024).toFixed(0)} MB`;

export class GolarionMapSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: GolarionMapPlugin,
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    const s = this.plugin.settings;
    containerEl.empty();

    new Setting(containerEl).setName("Map data").setHeading();

    new Setting(containerEl)
      .setName("Where the map comes from")
      .setDesc(
        "PathfinderWiki streams tiles from map.pathfinderwiki.com as you look around. " +
          "Offline copy reads a downloaded copy from disk (desktop only). " +
          "Your own server reads a copy served by server/serve.mjs, which is how phones and tablets can use an offline copy.",
      )
      .addDropdown((d) => {
        d.addOption("official", "PathfinderWiki (online)");
        if (Platform.isDesktopApp) d.addOption("offline", "Offline copy on this computer");
        d.addOption("custom", "Your own server");
        d.setValue(s.source).onChange(async (v) => {
          s.source = v as SourceMode;
          await this.plugin.saveSettings(true);
          this.display();
        });
      });

    if (s.source === "custom") {
      new Setting(containerEl)
        .setName("Server address")
        .setDesc("For example http://192.168.1.20:8765 (see the README).")
        .addText((t) =>
          t.setValue(s.customUrl).onChange(async (v) => {
            s.customUrl = v.trim();
            await this.plugin.saveSettings(true);
          }),
        );
    }

    if (Platform.isDesktopApp) {
      new Setting(containerEl)
        .setName("Offline copy folder")
        .setDesc(
          `Absolute path. Leave empty to use ${this.plugin.defaultOfflineDir()}. ` +
            "About 700 MB, so pick a folder your sync service does not copy if you sync this vault.",
        )
        .addText((t) =>
          t
            .setPlaceholder(this.plugin.defaultOfflineDir())
            .setValue(s.offlineDir)
            .onChange(async (v) => {
              s.offlineDir = v.trim();
              await this.plugin.saveSettings(s.source === "offline");
            }),
        );

      const status = new Setting(containerEl).setName("Offline copy");
      const statusDesc = status.descEl.createDiv();
      void this.plugin.offlineStatus().then((st) => {
        statusDesc.setText(
          st
            ? `Map build ${st.version}, ${mb(st.bytes)}, downloaded ${st.downloadedAt ? new Date(st.downloadedAt).toLocaleString() : "?"}.`
            : "Not downloaded yet.",
        );
      });
      status.addButton((b) =>
        b
          .setButtonText(this.plugin.download ? "Downloading…" : "Download / update")
          .setCta()
          .setDisabled(!!this.plugin.download)
          .onClick(async () => {
            await this.plugin.downloadOffline();
            this.display();
          }),
      );
      if (this.plugin.download)
        status.addButton((b) => b.setButtonText("Cancel").onClick(() => this.plugin.cancelDownload()));
      status.addExtraButton((b) =>
        b
          .setIcon("trash")
          .setTooltip("Delete the offline copy")
          .onClick(async () => {
            await this.plugin.deleteOffline();
            new Notice("Offline map copy deleted.");
            this.display();
          }),
      );
    }

    new Setting(containerEl).setName("Pins").setHeading();

    new Setting(containerEl)
      .setName("Frontmatter property")
      .setDesc(
        'Notes with this property are pinned, e.g. golarion: [46.1, -23.86] (latitude, longitude). ' +
          "Optional extras: <property>-zoom and <property>-color.",
      )
      .addText((t) =>
        t.setValue(s.frontmatterKey).onChange(async (v) => {
          s.frontmatterKey = v.trim() || DEFAULT_SETTINGS.frontmatterKey;
          await this.plugin.saveSettings();
          this.plugin.refreshPins();
        }),
      );

    new Setting(containerEl)
      .setName("Folder for new place notes")
      .setDesc("Where 'New note here' creates notes. Empty = vault root.")
      .addText((t) =>
        t
          .setPlaceholder("Places")
          .setValue(s.newNoteFolder)
          .onChange(async (v) => {
            s.newNoteFolder = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Zoom when jumping to a place")
      .setDesc("Used by links and pins that do not give their own zoom.")
      .addSlider((sl) =>
        sl
          .setLimits(3, 14, 0.5)
          .setValue(s.defaultJumpZoom)
          .setDynamicTooltip()
          .onChange(async (v) => {
            s.defaultJumpZoom = v;
            await this.plugin.saveSettings();
          }),
      );

    containerEl.createEl("p", {
      cls: "setting-item-description",
      text:
        "Map data © the PathfinderWiki mapping project (CC BY-NC-SA 4.0), based on GIS data by John Mechalas. " +
        "Uses trademarks and/or copyrights owned by Paizo Inc., used under Paizo's Community Use Policy. " +
        "Not published, endorsed, or approved by Paizo.",
    });
  }
}
