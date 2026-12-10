import { describe, expect, it } from "vitest";
import { SeekBar } from "../src/karaoke/controls";

/** A range input stand-in: just the fields the seek bar sets and the handlers it installs. */
function fakeRange() {
  return { min: "", max: "", step: "", value: "", oninput: null as null | (() => void), onchange: null as null | (() => void) };
}

describe("SeekBar", () => {
  it("follows playback, holds still while dragged, and seeks on release", () => {
    const el = fakeRange();
    const seeks: number[] = [];
    const previews: number[] = [];
    const bar = new SeekBar(el as unknown as HTMLInputElement, (t) => seeks.push(t), (t) => previews.push(t));

    bar.update(12.5, 200);
    expect(el.max).toBe("200");
    expect(el.value).toBe("12.5");

    el.value = "90";
    el.oninput!();
    expect(bar.isDragging).toBe(true);
    expect(previews).toEqual([90]);
    bar.update(13, 200); // playback moves on, the thumb stays where the finger is
    expect(el.value).toBe("90");
    expect(seeks).toEqual([]);

    el.onchange!();
    expect(seeks).toEqual([90]);
    expect(bar.isDragging).toBe(false);
    bar.update(90.1, 200);
    expect(el.value).toBe("90.1");
  });
});
