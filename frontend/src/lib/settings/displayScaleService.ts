import { prefs } from "../prefs";

/**
 * Screen size of this machine: how tightly the app is drawn. A device preference,
 * never part of the store's settings, because each till has its own monitor.
 *
 * Done with two CSS variables (spacing in tailwind.config.js, text in index.css)
 * rather than CSS `zoom` or a webview API: it behaves the same on the Windows 7
 * WebView2 (Chromium 109) as everywhere else and keeps popover positions exact.
 */
export type DisplaySize = "auto" | "standard" | "compact" | "xcompact";

type Level = Exclude<DisplaySize, "auto">;

const PREF_NAME = "display_size";

// Text shrinks less than spacing so it stays readable.
export const DISPLAY_LEVELS: Record<Level, { label: string; space: number; text: number }> = {
  standard: { label: "Standard", space: 1, text: 1 },
  compact: { label: "Compact", space: 0.85, text: 0.93 },
  xcompact: { label: "Extra compact", space: 0.75, text: 0.87 },
};

export const DISPLAY_SIZE_OPTIONS: Array<{ value: DisplaySize; label: string }> = [
  { value: "auto", label: "Automatic (compact on small screens)" },
  { value: "standard", label: DISPLAY_LEVELS.standard.label },
  { value: "compact", label: DISPLAY_LEVELS.compact.label },
  { value: "xcompact", label: DISPLAY_LEVELS.xcompact.label },
];

/** Automatic goes by the monitor, not the window, so resizing never rescales. */
export function resolveDisplayLevel(size: DisplaySize, screenWidth: number, screenHeight: number): Level {
  if (size !== "auto") return size;
  if (screenWidth <= 0 || screenHeight <= 0) return "standard";
  return screenWidth <= 1280 || screenHeight <= 720 ? "compact" : "standard";
}

export function getDisplaySize(): DisplaySize {
  const stored = prefs.getJSON<DisplaySize>(PREF_NAME, "auto");
  return DISPLAY_SIZE_OPTIONS.some((o) => o.value === stored) ? stored : "auto";
}

export function applyDisplaySize(size: DisplaySize = getDisplaySize()): void {
  if (typeof document === "undefined" || !document.documentElement) return;
  const level = resolveDisplayLevel(size, window.screen?.width ?? 0, window.screen?.height ?? 0);
  const { space, text } = DISPLAY_LEVELS[level];
  document.documentElement.style.setProperty("--ui-space", String(space));
  document.documentElement.style.setProperty("--ui-text", String(text));
  // index.css drops the top bar's optional labels so every menu item fits.
  document.documentElement.toggleAttribute("data-compact", level !== "standard");
}

export function setDisplaySize(size: DisplaySize): void {
  prefs.setJSON(PREF_NAME, size);
  applyDisplaySize(size);
  // The top menu measures its items once; a resize event makes it measure again.
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent("lamsuite-display-size-changed", { detail: size }));
  }
}
