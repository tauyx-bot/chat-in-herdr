// The timeline's own scroller. Only the rows on screen (plus some margin)
// are built, as ordinary elements, so cards can have their own click and
// hover handlers (rows of the app's virtual lists can't). Each row's height
// is measured with on_size_change once drawn; unmeasured rows use an
// estimate. While sticky, the last row's bottom is pinned to the viewport's
// bottom (absolute bottom 0), so a growing streamed answer needs no second
// layout pass. Scrolling up unsticks; reaching the bottom sticks again.
// A new row is drawn in the frame that makes room for it, with no fade: the
// rows above move at once, so a fade would show a blank hole first (#16).
//
// Every height and offset here is in layout px, the unit top() and bottom()
// take. What the window reports (on_size_change, a wheel's delta) is in window
// pt, layout px × the UI zoom: `scale()` (the mod's, util.js uiScale) converts
// each one where it's read (#28). A row's height in layout px doesn't change
// with the zoom (its text sizes are layout px), so a stored height stays right
// across a zoom change; the viewport's doesn't, so viewH is derived from its
// reported height at the current scale.

import { div } from "gpui-kit";
import { v_flex } from "gpui-base";

let serial = 0;
const EST = { user: 72, assistant: 140, block: 100, thinking: 34, tool: 40, notice: 30, process: 44, earlier: 34, error: 40, sidegroup: 32, sidesession: 30 };

export class Timeline {
  // scale(): window pt per layout px, read when a size or a wheel event comes in.
  constructor(id, scale) {
    // Size notifications are keyed by element ID. Reusing it between sessions
    // suppresses the first measurement when both viewports are the same size.
    this.id = `${id}-${++serial}`;
    this.generation = 0;
    this.pending = false;
    this.velocity = 0;
    this.scale = scale;
    this.heights = new Map();
    this.widths = new Map(); // row id → the width (layout px) its height was measured at
    this.offsets = new Map();
    this.sticky = true;
    this.top = 0;
    this.total = 0;
    this.shown = [];
    this.viewPt = 0; // the viewport's height as reported (window pt)
    this.anchor = null; // history went in front: {rows: [{id, dy}] on screen then, laid: `laid` then}
    this.laid = null; // the last view()'s layout: {items, offs (layout px)}
    this.heightsSeen = null; // debug only (trace()): row id → [[ms, height]…], the heights it was measured at
  }

  get viewH() {
    const height = this.viewPt / this.scale();
    return Number.isFinite(height) && height > 0 ? height : 0;
  }

  detach() {
    this.generation++;
    this.pending = false;
    this.anchor = null;
  }

  invalidate(cx) {
    if (this.pending) return;
    this.pending = true;
    const generation = this.generation;
    cx.timer.after(0, c => {
      if (generation !== this.generation) return;
      this.pending = false;
      c.notify();
    });
  }

  h(r) {
    const measured = this.heights.get(r.id);
    return Number.isFinite(measured) && measured > 0 ? measured : EST[r.kind] ?? 60;
  }

  scrollBy(dy) {
    if (!Number.isFinite(dy)) return;
    this.velocity = dy;
    if (this.sticky && dy > 0) {
      this.sticky = false;
      this.top = Math.max(0, this.total - this.viewH);
    }
    if (this.sticky) return;
    this.top -= dy;
    if (this.top < 0) this.top = 0;
    if (dy < 0 && this.top >= this.total - this.viewH - 24) this.sticky = true;
  }

  // Debug: the rows built, in order, each with its y in the viewport (layout px).
  rowsAt() {
    return [...this.offsets].map(([id, o]) => ({ id, y: Math.round(o - this.top) }));
  }

  trace(debug) {
    this.heightsSeen = debug.trace();
  }

  toBottom() {
    this.sticky = true;
  }

  /** Scroll so the row containing an item is near the top (search / turn navigation). */
  revealItem(itemId, pad = 80) {
    if (!this.laid) return false;
    const index = this.laid.items.findIndex((row) =>
      (row.item && row.item.id === itemId) ||
      (Array.isArray(row.group) && row.group.some((entry) => entry && entry.id === itemId)),
    );
    if (index < 0) return false;
    this.sticky = false;
    this.top = Math.max(0, Math.min(this.total - this.viewH, this.laid.offs[index] - pad));
    return true;
  }

  // Items were put in front (history): keep what's on screen where it is. The
  // next view() finds one of the rows shown now and puts it back at the same
  // y. (The items themselves don't say how much room they take: tools and
  // thinking fold into groups, and some items draw nothing.) When none of them
  // is left (all regrouped), top moves by as much as the first row that was
  // there before did: the estimated height of the new rows in front of it.
  prepended() {
    if (this.sticky) return;
    const rows = this.rowsAt().filter(r => r.id !== 'history-loading');
    const visible = rows.findIndex(r => r.y >= 0 && r.y < this.viewH);
    if (visible > 0) rows.unshift(...rows.splice(visible, 1));
    this.anchor = { rows: rows.map(({id,y}) => ({id,dy:y})), laid:this.laid };
  }

  // The view's top after a prepend, laid out at `offs` now (null: leave it).
  anchored(items, offs) {
    const index = new Map(items.map((it, i) => [it.id, i]));
    const kept = this.anchor.rows.find((x) => index.has(x.id));
    if (kept) return offs[index.get(kept.id)] - kept.dy;
    const was = this.anchor.laid;
    if (!was) return null;
    const before = new Map(was.items.map((it, i) => [it.id, i]));
    const i = items.findIndex((it) => before.has(it.id));
    return i < 0 ? null : this.top + offs[i] - was.offs[before.get(items[i].id)];
  }

  // items: the rows (rows.js); row(r): its element; onNearTop(): page older
  // items; thumb: the scrollbar's color (drawn at the pane's edge while scrolled up).
  view(items, row, { onNearTop, thumb } = {}) {
    const generation = this.generation;
    if (!Number.isFinite(this.top)) this.top = 0;
    const height = this.viewH;
    const margin = Math.max(400, height * 0.85);
    const ahead = Math.min(height, Math.abs(this.velocity));
    const above = margin + (this.velocity > 0 ? ahead : 0);
    const below = margin + (this.velocity < 0 ? ahead : 0);
    this.velocity = 0;
    let total = 0;
    const offs = new Array(items.length);
    for (let i = 0; i < items.length; i++) {
      offs[i] = total;
      total += this.h(items[i]);
    }
    this.total = total;
    if (this.anchor) {
      const top = this.sticky ? null : this.anchored(items, offs);
      if (top != null) this.top = top;
      this.anchor = null;
    }
    this.laid = { items, offs };
    const rows = [];
    let place;
    if (this.sticky || total <= this.viewH) {
      let used = 0;
      let i = items.length - 1;
      while (i >= 0 && (used < height + above || items.length - 1 - i < 8)) used += this.h(items[i--]);
      for (let k = i + 1; k < items.length; k++) rows.push(k);
      this.top = Math.max(0, total - this.viewH);
      place = (e) => (total <= this.viewH ? e.top(0) : e.bottom(0));
    } else {
      this.top = Math.max(0, Math.min(this.top, total - this.viewH));
      let i = 0, end = items.length;
      while (i < end) {
        const mid = (i + end) >>> 1;
        if (offs[mid] + this.h(items[mid]) < this.top - above) i = mid + 1;
        else end = mid;
      }
      const first = i < items.length ? offs[i] : 0;
      while (i < items.length && (offs[i] < this.top + height + below || rows.length < 8)) rows.push(i++);
      place = (e) => e.top(first - this.top);
    }
    this.offsets = new Map(rows.map((i) => [items[i].id, offs[i]]));
    this.shown = rows.map((i) => items[i].id);
    if (this.viewH > 0 && onNearTop && (total <= this.viewH || (!this.sticky && this.top < 300))) onNearTop(false);
    const measured = (it) => div().id(`${this.id}-row-${it.id}`).w_full().flex_none()
      .child(row(it)).on_size_change((s, cx) => {
      if (generation !== this.generation || !this.offsets.has(it.id)) return;
      const h = s.height / this.scale();
      const w = s.width / this.scale();
      if (!Number.isFinite(h) || !Number.isFinite(w) || h <= 0 || w <= 0) return;
      const old = this.heights.get(it.id);
      const rewrapped = Math.abs((this.widths.get(it.id) ?? w) - w) >= 0.5; // the pane's width or the zoom changed
      this.widths.set(it.id, w);
      if (old !== undefined && Math.abs(old - h) < 0.01) return;
      const was = this.h(it); // the height it was laid out with: its last measure, else the estimate
      this.heights.set(it.id, h);
      this.total += h - was;
      this.heightsSeen?.add(it.id, Math.round(h));
      // The rows after it move by as much, so their offsets (a prepend's anchor) do too.
      const off = this.offsets.get(it.id);
      if (off !== undefined) {
        for (const [id, o] of this.offsets) if (o > off) this.offsets.set(id, o + h - was);
        // A row whose top is above the view changed size: keep what's on screen still.
        const entirelyAbove = off + was <= this.top;
        const straddles = off < this.top && !entirelyAbove;
        // A straddling row keeps its bottom (the view moves) when it shrank (a "Show less" stays
        // under the pointer), rewrapped to a new width (zoom, resize) or was first measured (its
        // estimate corrected). Only one whose content grew keeps its top: it grows downward, and
        // the text being read stays put (#91).
        const keepsBottom = straddles && (h < was || rewrapped || old === undefined);
        if (!this.sticky && (entirelyAbove || keepsBottom)) this.top += h - was;
      }
      // A known row shrinking also uncovers space, even when pinned to bottom.
      if (!this.sticky || old === undefined || h < was || this.total <= this.viewH) this.invalidate(cx);
    });
    return div().id(this.id).relative().flex_1().min_h(0).w_full().overflow_hidden()
      .on_size_change((s, cx) => {
        if (generation !== this.generation || !Number.isFinite(s.height) || s.height <= 0 || s.height === this.viewPt) return;
        this.viewPt = s.height;
        this.invalidate(cx);
      })
      .on_scroll_wheel((e, cx) => {
        if (generation !== this.generation) return;
        const before = [this.top, this.sticky];
        const dy = e.delta_lines?.y ? e.delta_lines.y * 32 : e.delta.y / this.scale();
        this.scrollBy(dy);
        if (dy > 0 && this.top < 300) onNearTop?.(true);
        if (before[0] !== this.top || before[1] !== this.sticky) cx.notify();
      })
      .child(place(v_flex().absolute().left(0).right(0)).children(rows.map((i) => measured(items[i]))))
      .when(!this.sticky && total > this.viewH && Boolean(thumb), (e) => {
        const h = Math.max(28, (this.viewH * this.viewH) / total);
        const y = ((this.viewH - h) * this.top) / Math.max(1, total - this.viewH);
        return e.child(div().absolute().right(3).top(y).w(5).h(h).rounded(3).bg(thumb));
      });
  }
}
