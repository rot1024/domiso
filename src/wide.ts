import { useSyncExternalStore } from "react";

/** A PC's window, as in style.css: the tabs stand on the left, and a song is shown next to the list of songs. */
const wide = matchMedia("(min-width: 900px)");
export const isWide = () => wide.matches;
const onWide = (f: () => void) => {
  wide.addEventListener("change", f);
  return () => wide.removeEventListener("change", f);
};
export const useWide = () => useSyncExternalStore(onWide, isWide);
