import { prefs, savePrefs } from "../ui";
import type { Channel, KaraokePlayer } from "./player";

const CHANNEL_LABELS: Record<Channel, string> = {
  original: "原曲",
  inst: "伴奏",
  voice: "お手本の声",
  melody: "ガイドメロディ",
  solfa: "ドレミの声",
  mine: "自分の声",
};
const MAX_VOLUME = 1.5;

/**
 * One slider per sound in `channels` (by default, what the player is playing now), in `rows`; `panel`
 * is hidden when there is none. Changes apply at once and are remembered (shared by every screen).
 */
export function renderVolumes(p: KaraokePlayer, panel: HTMLElement, rows: HTMLElement, channels: Channel[] = p.channels) {
  const els = channels.map((c) => {
    const row = document.createElement("label");
    row.className = "volume-row";
    const name = document.createElement("span");
    name.textContent = CHANNEL_LABELS[c];
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = String(MAX_VOLUME * 100);
    slider.step = "5";
    slider.value = String(Math.round((prefs.volumes[c] ?? 1) * 100));
    const value = document.createElement("output");
    const show = () => (value.textContent = `${slider.value}%`);
    show();
    slider.oninput = () => {
      p.setVolume(c, Number(slider.value) / 100);
      show();
    };
    slider.onchange = () => {
      prefs.volumes = { ...prefs.volumes, [c]: Number(slider.value) / 100 };
      savePrefs();
    };
    row.append(name, slider, value);
    return row;
  });
  rows.replaceChildren(...els);
  panel.hidden = !els.length;
}

/**
 * A slider over the whole song. It follows playback, except while being dragged; letting go seeks there.
 * While dragging, `preview` gets the time under the thumb (to show it).
 */
export class SeekBar {
  private dragging = false;

  constructor(
    private el: HTMLInputElement,
    seek: (t: number) => void,
    preview: (t: number) => void = () => {},
  ) {
    el.min = "0";
    el.step = "0.1";
    el.oninput = () => {
      this.dragging = true;
      preview(Number(el.value));
    };
    el.onchange = () => {
      this.dragging = false;
      seek(Number(el.value));
    };
  }

  /** While dragging, the time shown should be the thumb's, not playback's. */
  get isDragging(): boolean {
    return this.dragging;
  }

  /** Call every frame. */
  update(position: number, duration: number) {
    if (this.dragging) return;
    this.el.max = String(duration);
    this.el.value = String(position);
  }
}
