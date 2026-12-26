import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const src = readFileSync(resolve("mods/chat-in-herdr/render/tokens.js"), "utf8");
function palette(name) {
  const block = src.match(new RegExp(`const ${name} = \\{([\\s\\S]*?)\\};`));
  if (!block) throw new Error(`missing ${name}`);
  const out = {};
  for (const line of block[1].split("\n")) {
    const hit = line.match(/(\w+):\s*"(#[0-9a-fA-F]{6,8})"/);
    if (hit) out[hit[1]] = hit[2];
  }
  return out;
}
function luminance(hex) {
  let h = hex.replace("#", "");
  if (h.length === 8) h = h.slice(0, 6);
  const c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a, b) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
let failed = false;
for (const name of ["LIGHT", "DARK"]) {
  const t = palette(name);
  for (const fg of ["ink", "ink2", "ink3", "caption", "blue", "green", "red", "amber"]) {
    for (const bg of ["bg", "sidebar", "surface", "block", "control", "menu", ...(fg === "amber" ? ["warnSoft"] : fg === "blue" ? ["blueSoft"] : [])]) {
      const ratio = contrast(t[fg], t[bg]);
      const ok = ratio >= 4.5;
      if (!ok) failed = true;
      console.log(`${name.padEnd(5)} ${fg.padEnd(7)} on ${bg.padEnd(8)} ${ratio.toFixed(2)} ${ok ? "OK" : "FAIL"}`);
    }
  }
}
if (failed) process.exitCode = 1;
