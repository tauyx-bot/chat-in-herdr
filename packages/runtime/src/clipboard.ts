import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * Save the clipboard image as a PNG in `dir`. Returns its absolute path.
 * Text-only clipboards and platforms without a supported clipboard tool fail
 * with a short, user-readable reason (never a raw command line).
 */
export async function readClipboardImage(dir: string, platform: NodeJS.Platform = process.platform): Promise<string> {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  const out = join(dir, `clipboard-${stamp}-${Math.floor(Math.random() * 1e6)}.png`);
  if (platform === "win32") {
    const encoded = Buffer.from(out, "utf8").toString("base64");
    const script = [
      "Add-Type -AssemblyName System.Windows.Forms",
      "Add-Type -AssemblyName System.Drawing",
      "$img = [System.Windows.Forms.Clipboard]::GetImage()",
      "if ($null -eq $img) { exit 2 }",
      `$out = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))`,
      "$img.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)",
      "$img.Dispose()",
    ].join("; ");
    try {
      await run("powershell.exe", ["-NoProfile", "-STA", "-NonInteractive", "-Command", script], { timeout: 8000, windowsHide: true });
      return out;
    } catch (error: any) {
      if (error?.code === 2 || /exit code 2/i.test(String(error?.message ?? ""))) throw new Error("剪贴板中没有图片");
      throw new Error("无法读取剪贴板图片，请改用附件按钮选择文件");
    }
  }
  if (platform === "darwin") {
    const script = `set theFile to (open for access POSIX file "${out.replace(/"/g, '\\"')}" with write permission)
set eof theFile to 0
write (the clipboard as «class PNGf») to theFile
close access theFile`;
    try {
      await run("osascript", ["-e", script], { timeout: 8000 });
      return out;
    } catch {
      throw new Error("剪贴板中没有图片");
    }
  }
  try {
    const result: any = await run("xclip", ["-selection", "clipboard", "-t", "image/png", "-o"], { timeout: 8000, encoding: "buffer" });
    if (!result?.stdout?.length) throw new Error("empty");
    await writeFile(out, result.stdout);
    return out;
  } catch {
    throw new Error("剪贴板中没有图片，或系统缺少 xclip");
  }
}
