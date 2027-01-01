import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Seek, Time } from "../src/controls";
import type { KaraokePlayer } from "../src/karaoke/player";

const player = { position: 72.54, duration: 200 } as KaraokePlayer;
const html = (dragged: number | null) =>
  renderToStaticMarkup(createElement(Seek, { player, dragged, onDrag: () => {} })) + renderToStaticMarkup(createElement(Time, { player, dragged }));

describe("Seek", () => {
  it("follows playback", () => {
    expect(html(null)).toContain('value="72.5"');
    expect(html(null)).toContain("1:12 / 3:20");
  });

  it("stays where the finger is while dragged, and shows that time", () => {
    expect(html(90)).toContain('value="90"');
    expect(html(90)).toContain("1:30 / 3:20");
  });
});
