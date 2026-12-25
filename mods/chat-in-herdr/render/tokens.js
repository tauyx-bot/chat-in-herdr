// DSH Web light tokens (ui-theme design-platform.css / base.css), frozen to
// light: this mod does not follow Herdr's dark themes.
import { settings } from "herdr";

export const T = {
  bg: "#ffffff",
  sidebar: "#f9fafb", // neutral-bluish-50
  selected: "#ebeef2", // neutral-bluish-100
  hover: "#2631480f", // rgba(38,49,72,.06)
  bubble: "#edf3fe", // deepseek-50
  block: "#f9fafb",
  control: "#f5f6f7", // neutral-bluish-60
  menu: "#f8f9fa",
  ink: "#0f1115", // neutral-bluish-1000
  ink2: "#61666b", // neutral-bluish-700
  ink3: "#81858c", // neutral-bluish-600
  caption: "#adb2b8", // neutral-bluish-400
  line1: "#0000000a",
  line2: "#0000001a",
  line3: "#0000001f",
  blue: "#4176e6", // deepseek-500
  blueSoft: "#edf3fe",
  green: "#22c55e",
  red: "#ef4444",
  amber: "#f59e0b",
  white: "#ffffff",
};

export const F = { body: 14, bodyLh: 24, sm: 13, smLh: 20, cap: 12, capLh: 18, code: 13, codeLh: 20 };
export const R = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, panel: 28 };
export const COLUMN = 748;

/** Herdr's UI zoom: window points per layout pixel. */
export function uiScale() {
  const z = Number(settings()?.zoom);
  return z > 0 && Number.isFinite(z) ? z : 1;
}

/** The terminal font the user chose, used for code blocks (as the old mod did). */
export function monoFont() {
  const s = settings() ?? {};
  return s.font_family ?? s.font ?? "JetBrains Mono";
}

export function fileName(path) {
  return String(path || "").split(/[\\/]/).pop() || "文件";
}
