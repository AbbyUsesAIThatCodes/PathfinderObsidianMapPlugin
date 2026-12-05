// The timeline control: a slider over the map's eras, with step buttons and
// a "today" shortcut. It only reports the chosen era; the caller applies it.

import type { IControl } from "maplibre-gl";
import { present, type Era, type Timeline } from "./timeline";

export class TimeSlider implements IControl {
  private container: HTMLElement;
  private input: HTMLInputElement;
  private label: HTMLElement;
  private todayBtn: HTMLButtonElement;
  private prevBtn: HTMLButtonElement;
  private nextBtn: HTMLButtonElement;
  private current: Era;

  constructor(
    private readonly timeline: Timeline,
    initial: Era,
    private readonly onChange: (era: Era) => void,
  ) {
    this.current = initial;
    const eras = timeline.eras;
    const c = (this.container = document.createElement("div"));
    c.className = "maplibregl-ctrl maplibregl-ctrl-group gm-time";
    c.setAttribute("role", "group");
    c.setAttribute("aria-label", "Map year");

    const top = c.appendChild(document.createElement("div"));
    top.className = "gm-time-top";
    const icon = top.appendChild(document.createElement("span"));
    icon.className = "gm-time-icon";
    icon.textContent = "⏳";
    icon.setAttribute("aria-hidden", "true");
    this.label = top.appendChild(document.createElement("span"));
    this.label.className = "gm-time-label";
    this.label.setAttribute("aria-live", "polite");
    this.todayBtn = top.appendChild(document.createElement("button"));
    this.todayBtn.className = "gm-time-today";
    this.todayBtn.type = "button";
    this.todayBtn.textContent = "Today";
    this.todayBtn.title = `Back to the present (${present(timeline).label})`;
    this.todayBtn.onclick = () => this.choose(present(timeline));

    const row = c.appendChild(document.createElement("div"));
    row.className = "gm-time-row";
    this.prevBtn = this.stepButton(row, "‹", "Earlier era", -1);
    this.input = row.appendChild(document.createElement("input"));
    this.input.type = "range";
    this.input.min = String(eras[0].id);
    this.input.max = String(eras[eras.length - 1].id);
    this.input.step = "1";
    this.input.setAttribute("aria-label", "Map year");
    this.input.addEventListener("input", () => this.choose(this.eraById(Number(this.input.value))));
    this.nextBtn = this.stepButton(row, "›", "Later era", +1);

    // Keep map gestures from starting when using the control.
    for (const ev of ["mousedown", "touchstart", "wheel", "dblclick"]) c.addEventListener(ev, (e) => e.stopPropagation());
    this.render();
  }

  onAdd(): HTMLElement {
    return this.container;
  }

  onRemove(): void {
    this.container.remove();
  }

  get era(): Era {
    return this.current;
  }

  /** Moves the slider without telling the caller (e.g. when a link set the year). */
  set(era: Era): void {
    this.current = era;
    this.render();
  }

  private choose(era: Era): void {
    if (era.id === this.current.id) return;
    this.current = era;
    this.render();
    this.onChange(era);
  }

  private eraById(id: number): Era {
    return this.timeline.eras.find((e) => e.id === id) ?? present(this.timeline);
  }

  private stepButton(parent: HTMLElement, text: string, title: string, delta: number): HTMLButtonElement {
    const b = parent.appendChild(document.createElement("button"));
    b.type = "button";
    b.className = "gm-time-step";
    b.textContent = text;
    b.title = title;
    b.setAttribute("aria-label", title);
    b.onclick = () => this.choose(this.eraById(this.current.id + delta));
    return b;
  }

  private render(): void {
    const eras = this.timeline.eras;
    const isNow = this.current.id === present(this.timeline).id;
    this.input.value = String(this.current.id);
    this.input.setAttribute("aria-valuetext", this.current.label);
    this.label.textContent = this.current.label;
    this.container.classList.toggle("is-past", !isNow);
    this.todayBtn.hidden = isNow;
    this.prevBtn.disabled = this.current.id <= eras[0].id;
    this.nextBtn.disabled = isNow;
  }
}
