import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";

const require = createRequire(import.meta.url);

export interface MathRequestItem {
  source: string;
  display: boolean;
  ink?: string;
}

export interface MathResult {
  w: number;
  h: number;
  /** Path relative to Herdr appHome, suitable for gpui-kit image(path). */
  path: string;
}

let mathjax: any;
let TeX: any;
let SVG: any;
let liteAdaptor: any;
let RegisterHTMLHandler: any;
let adaptor: any;
let initialized = false;

function init(): void {
  if (initialized) return;
  initialized = true;
  ({ mathjax } = require("mathjax-full/js/mathjax.js"));
  ({ TeX } = require("mathjax-full/js/input/tex.js"));
  ({ SVG } = require("mathjax-full/js/output/svg.js"));
  ({ liteAdaptor } = require("mathjax-full/js/adaptors/liteAdaptor.js"));
  ({ RegisterHTMLHandler } = require("mathjax-full/js/handlers/html.js"));
  require("mathjax-full/js/input/tex/ams/AmsConfiguration.js");
  require("mathjax-full/js/input/tex/newcommand/NewcommandConfiguration.js");
  adaptor = liteAdaptor();
  RegisterHTMLHandler(adaptor);
}

const INK = /^#[a-f0-9]{6}$/i;
const CACHE_SUBDIR = "mods/chat-in-herdr/math-cache";

function dimensionsFromSvg(svg: string): { w: number; h: number } | null {
  const m = /<svg[^>]*\bwidth="(\d+)"[^>]*\bheight="(\d+)"/.exec(svg);
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  return w > 0 && h > 0 ? { w, h } : null;
}

export function mathCacheDir(appHome: string): string {
  return join(appHome, CACHE_SUBDIR);
}

export function renderMathBatch(items: MathRequestItem[], appHome: string): Array<MathResult | null> {
  const dir = mathCacheDir(appHome);
  mkdirSync(dir, { recursive: true });
  return items.map((item) => {
    try {
      const source = String(item?.source ?? "");
      const display = item?.display === true;
      const ink = typeof item?.ink === "string" && INK.test(item.ink) ? item.ink : "#222222";
      if (!source || source.length > 6000) return null;
      const key = createHash("sha256")
        .update(JSON.stringify([source, display, ink, 15]))
        .digest("hex");
      const file = join(dir, key + ".svg");
      if (existsSync(file)) {
        try {
          const dims = dimensionsFromSvg(readFileSync(file, "utf8"));
          if (dims) {
            return { ...dims, path: relative(appHome, file).replace(/\\/g, "/") };
          }
        } catch {}
      }
      init(); // loading MathJax takes a while: only when a formula isn't on disk yet
      const doc = mathjax.document("", {
        InputJax: new TeX({ packages: ["base", "ams", "newcommand"], maxMacros: 300, maxBuffer: 12000 }),
        OutputJax: new SVG({ fontCache: "none" }),
      });
      const tex = source.replace(/\\tag\{([^{}]+)\}\s*$/, (_, n) => `\\qquad (${n})`);
      const el = adaptor.firstChild(doc.convert(tex, { display, em: 15, ex: 7.5, containerWidth: 800 }));
      let svg = adaptor.outerHTML(el);
      if (svg.includes("data-mjx-error")) return null;
      const box = adaptor.getAttribute(el, "viewBox").split(/\s+/).map(Number);
      const viewBox = adaptor.getAttribute(el, "viewBox");
      const w = Math.ceil(box[2] * 0.015) + 2;
      const h = Math.ceil(box[3] * 0.015) + 2;
      if (!(w > 0 && h > 0 && w < 9000 && h < 3000)) return null;
      svg = svg
        .replace(/currentColor/g, ink)
        .replace(
          /<svg[^>]*>/,
          `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="${viewBox}">`,
        );
      if (!existsSync(file)) writeFileSync(file, svg, "utf8");
      return { w, h, path: relative(appHome, file).replace(/\\/g, "/") };
    } catch {
      return null;
    }
  });
}
