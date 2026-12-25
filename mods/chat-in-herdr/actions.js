// Small UI actions that need the Herdr context.
export function copyToClipboard(cx, text) {
  try {
    cx.write_to_clipboard(String(text ?? ""));
  } catch {}
}
