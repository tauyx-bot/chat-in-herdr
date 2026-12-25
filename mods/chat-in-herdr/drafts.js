// Per-session drafts and attachment lists, kept in memory and mirrored to the Runtime.
export class DraftBook {
  constructor() {
    this.texts = {};
    this.attachments = {};
    this.seq = {};
  }

  text(key) {
    return this.texts[key] ?? "";
  }

  setText(key, text) {
    this.texts[key] = String(text ?? "");
  }

  nextSeq(key) {
    const next = (this.seq[key] ?? 0) + 1;
    this.seq[key] = next;
    return next;
  }

  attachmentsFor(key) {
    const value = this.attachments[key];
    return value ? [...value] : [];
  }

  setAttachments(key, list) {
    this.attachments[key] = Array.isArray(list) ? [...list] : [];
  }
}
