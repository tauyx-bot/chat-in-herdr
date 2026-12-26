// Semantic colour tokens for the chat page, light and dark (plan2 §6.1).
// Every component reads T at render time; applyTheme() swaps the palette in place.
import { settings, theme } from "herdr";

const LIGHT = {
  bg: "#ffffff",
  sidebar: "#f8f9fa",
  surface: "#ffffff",
  selected: "#eceef1",
  hover: "#f1f2f4",
  bubble: "#edf3ff",
  block: "#f7f8fa",
  control: "#f3f5f8",
  menu: "#ffffff",
  ink: "#1a1d23",
  ink2: "#626873",
  ink3: "#686f7a",
  caption: "#858b96",
  line1: "#e9eaed",
  line2: "#0000001a",
  line3: "#0000001f",
  border: "#e6e8ec",
  blue: "#4d75f6",
  disabledBlue: "#b8cbfa",
  syntax: { keyword: '#8443ac', string: '#08724e', comment: '#69788c', function: '#2453ac',
    type: '#006e86', number: '#a84b17', constant: '#984e16', boolean: '#a12c5b', variable: '#243452',
    operator: '#46556f', punctuation: '#53617a', 'string.escape': '#a12c5b' },
  blueSoft: "#edf3fe",
  green: "#23804a",
  added: '#e7f6ed',
  removed: '#fff0f0',
  red: "#c93a3a",
  amber: "#9a5b00",
  warnSoft: "#fdf2e3",
  white: "#ffffff",
};

const DARK = {
  bg: "#17181a",
  sidebar: "#1d1e21",
  surface: "#222327",
  selected: "#30343d",
  hover: "#2a2c31",
  bubble: "#27364f",
  block: "#1e1f23",
  control: "#24262b",
  menu: "#222327",
  ink: "#ecedef",
  ink2: "#a9aeb8",
  ink3: "#959ba6",
  caption: "#8d939e",
  line1: "#ffffff0f",
  line2: "#ffffff1f",
  line3: "#ffffff2e",
  border: "#33353b",
  blue: "#6e97ff",
  blueSoft: "#253352",
  green: "#62c08a",
  red: "#f07c7c",
  amber: "#e5a84b",
  warnSoft: "#3a2f1c",
  white: "#ffffff",
};

/** The one object every render reads. Its keys are swapped by applyTheme(). */
export const T = { ...LIGHT };

function luminance(hex) {
  const match = /^#([0-9a-f]{6})/i.exec(String(hex || ""));
  if (!match) return 1;
  const value = parseInt(match[1], 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

let applied = "";
/** appearance: "auto" (follow Herdr's theme) | "light" | "dark". */
export function applyTheme(appearance) {
  let dark;
  if (appearance === "dark") dark = true;
  else if (appearance === "light") dark = false;
  else {
    let background = "";
    try {
      background = String(theme().background ?? (settings()?.background ?? ""));
    } catch {}
    dark = luminance(background) < 0.45;
  }
  const want = dark ? "dark" : "light";
  if (applied === want) return;
  applied = want;
  Object.assign(T, dark ? DARK : LIGHT);
}

export const F = { body: 14, bodyLh: 24, sm: 13, smLh: 20, cap: 12, capLh: 18, code: 13, codeLh: 20 };

/** User-adjustable body size 13–18; the rest of the scale follows proportionally. */
export function applyFontSize(size) {
  const body = Math.max(13, Math.min(18, Math.round(Number(size) || 14)));
  F.body = body;
  F.bodyLh = body + 10;
  F.sm = body - 1;
  F.smLh = Math.round((F.sm * 20) / 13);
  F.cap = body - 2;
  F.capLh = Math.round((F.cap * 18) / 12);
  F.code = body - 1;
  F.codeLh = F.code + 7;
  return body;
}
export const R = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, panel: 28 };
export function columns(view) {
  const available = view.width - (view.narrow || view.sidebarCollapsed ? 0 : view.sidebarWidth);
  const body = Math.min(available - 64, Math.max(680, Math.min(880, Math.round(available * 0.64))));
  return { body, dock: body + 32 };
}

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
