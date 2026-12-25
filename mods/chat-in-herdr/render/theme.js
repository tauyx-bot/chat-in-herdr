export function statusLabel(status) {
  if (status === "connected") return "已连接";
  if (status === "working") return "生成中";
  if (status === "connecting") return "连接中";
  if (status === "error") return "错误";
  return "未连接 · 预览";
}

export function isLight(hex) {
  const match = /^#([0-9a-f]{6})/i.exec(String(hex || ""));
  if (!match) return true;
  const value = parseInt(match[1], 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 140;
}

export function normalizeInk(color) {
  const value = String(color || "");
  return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : "#222222";
}

export function fileName(path) {
  return String(path || "").split(/[\\/]/).pop() || "文件";
}
