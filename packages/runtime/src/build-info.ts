import { readFileSync } from "node:fs";

export interface BuildInfo {
  version: string;
  commit?: string;
  builtAt?: number;
  buildId: string;
}

const FALLBACK: BuildInfo = { version: "0.0.0", buildId: "dev" };

export function readBuildInfo(): BuildInfo {
  try {
    const raw = readFileSync(new URL("../../../build-info.json", import.meta.url), "utf8");
    const value = JSON.parse(raw) as Partial<BuildInfo>;
    if (typeof value.buildId === "string" && value.buildId) {
      return {
        buildId: value.buildId,
        version: typeof value.version === "string" ? value.version : FALLBACK.version,
        ...(typeof value.commit === "string" ? { commit: value.commit } : {}),
        ...(typeof value.builtAt === "number" ? { builtAt: value.builtAt } : {}),
      };
    }
  } catch {}
  return FALLBACK;
}
