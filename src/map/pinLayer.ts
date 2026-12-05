// Your own places on the map: one DOM marker per pinned note. Markers are easy
// to click, hover and drag, and fine for the hundreds of pins a campaign vault
// has. Nothing here depends on Obsidian; the plugin passes callbacks in.

import * as maplibregl from "maplibre-gl";
import { type Map as MlMap } from "maplibre-gl";

export interface Pin {
  /** Stable id: the note's path. */
  id: string;
  name: string;
  lng: number;
  lat: number;
  /** Any CSS colour; falls back to the theme accent. */
  color?: string;
}

export interface PinCallbacks {
  onOpen?(pin: Pin, ev: MouseEvent): void;
  onMenu?(pin: Pin, ev: MouseEvent): void;
  onHover?(pin: Pin, ev: MouseEvent, el: HTMLElement): void;
  onMove?(pin: Pin, lng: number, lat: number): void;
}

interface Entry {
  pin: Pin;
  marker: maplibregl.Marker;
  el: HTMLElement;
  label: HTMLElement;
}

/** Below this zoom only the dots are shown, to keep the world view readable. */
const LABEL_MIN_ZOOM = 4;

export class PinLayer {
  private entries = new Map<string, Entry>();
  private editable = false;

  constructor(
    private readonly map: MlMap,
    private readonly cb: PinCallbacks,
  ) {
    const updateLabels = () =>
      map.getContainer().classList.toggle("gm-hide-pin-labels", map.getZoom() < LABEL_MIN_ZOOM);
    map.on("zoomend", updateLabels);
    updateLabels();
  }

  setPins(pins: Pin[]): void {
    const seen = new Set<string>();
    for (const pin of pins) {
      seen.add(pin.id);
      const e = this.entries.get(pin.id);
      if (e) this.update(e, pin);
      else this.entries.set(pin.id, this.create(pin));
    }
    for (const [id, e] of this.entries) {
      if (!seen.has(id)) {
        e.marker.remove();
        this.entries.delete(id);
      }
    }
  }

  get(id: string): Pin | undefined {
    return this.entries.get(id)?.pin;
  }

  setEditable(on: boolean): void {
    this.editable = on;
    for (const e of this.entries.values()) {
      e.marker.setDraggable(on);
      e.el.classList.toggle("is-editable", on);
    }
  }

  /** Briefly pulses a pin, e.g. after jumping to it from a link. */
  flash(id: string): void {
    const e = this.entries.get(id);
    if (!e) return;
    e.el.classList.remove("is-flashing");
    void e.el.offsetWidth; // restart the CSS animation
    e.el.classList.add("is-flashing");
    window.setTimeout(() => e.el.classList.remove("is-flashing"), 2600);
  }

  destroy(): void {
    for (const e of this.entries.values()) e.marker.remove();
    this.entries.clear();
  }

  private create(pin: Pin): Entry {
    const el = document.createElement("div");
    el.className = "gm-pin";
    el.setAttribute("role", "button");
    el.tabIndex = 0;
    const dot = el.appendChild(document.createElement("span"));
    dot.className = "gm-pin-dot";
    const label = el.appendChild(document.createElement("span"));
    label.className = "gm-pin-label";

    const marker = new maplibregl.Marker({ element: el, anchor: "left", offset: [-7, 0], draggable: this.editable });
    const entry: Entry = { pin, marker, el, label };
    this.update(entry, pin);
    marker.setLngLat([pin.lng, pin.lat]).addTo(this.map);
    el.classList.toggle("is-editable", this.editable);

    let dragged = false;
    marker.on("dragstart", () => (dragged = true));
    marker.on("dragend", () => {
      const ll = marker.getLngLat();
      entry.pin = { ...entry.pin, lng: ll.lng, lat: ll.lat };
      this.cb.onMove?.(entry.pin, ll.lng, ll.lat);
      window.setTimeout(() => (dragged = false), 0);
    });
    el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (!dragged) this.cb.onOpen?.(entry.pin, ev);
    });
    el.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") this.cb.onOpen?.(entry.pin, ev as unknown as MouseEvent);
    });
    el.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      this.cb.onMenu?.(entry.pin, ev);
    });
    el.addEventListener("mouseover", (ev) => this.cb.onHover?.(entry.pin, ev, el));
    return entry;
  }

  private update(e: Entry, pin: Pin): void {
    e.pin = pin;
    e.label.textContent = pin.name;
    e.el.setAttribute("aria-label", `${pin.name} (open note)`);
    e.el.style.setProperty("--gm-pin-color", pin.color || "var(--interactive-accent, #d4a017)");
    const cur = e.marker.getLngLat?.();
    if (!cur || cur.lng !== pin.lng || cur.lat !== pin.lat) e.marker.setLngLat([pin.lng, pin.lat]);
  }
}
