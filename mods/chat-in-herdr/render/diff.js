// Pure helpers for showing a diff.

/**
 * Lines with their real numbers: [{ no, sign, text }]. `no` is the line's place in
 * the new file (the old one for removed lines), or null when the diff has no
 * position ("@@" without numbers): a made-up number would be wrong.
 */
export function diffLines(diff, kind) {
  const lines = String(diff ?? "").replace(/\r?\n$/, "").split("\n");
  const whole = kind === "add" || kind === "delete"; // the whole file, so it starts at 1
  let oldNo = whole ? 1 : null;
  let newNo = whole ? 1 : null;
  let inHunk = whole;
  return lines.map((text) => {
    const hunk = /^@@(?: -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@)?/.exec(text);
    if (hunk) {
      oldNo = hunk[1] ? Number(hunk[1]) : null;
      newNo = hunk[2] ? Number(hunk[2]) : null;
      inHunk = true;
      return { no: null, sign: "@", text };
    }
    if (!inHunk && /^(?:diff |index |--- |\+\+\+ )/.test(text)) return { no: null, sign: "", text };
    if (text.startsWith("\\")) return { no: null, sign: "", text };
    const sign = text[0] === "+" || text[0] === "-" ? text[0] : "";
    const no = sign === "-" ? oldNo : newNo;
    if (sign !== "+" && oldNo !== null) oldNo++;
    if (sign !== "-" && newNo !== null) newNo++;
    return { no, sign, text };
  });
}

/** How many lines a diff adds and removes (its file headers don't count). */
export function diffStat(diff, kind) {
  let added = 0;
  let removed = 0;
  for (const line of diffLines(diff, kind)) {
    if (line.sign === "+") added++;
    else if (line.sign === "-") removed++;
  }
  return { added, removed };
}
