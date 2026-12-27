import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, run, openOverlay, theme, window, shared, layout, settings, nextCommand, setShared, exec, focused, notify, terminalRows, props } from "herdr";

// Space colors: same rule and shared "space.colors" store as my-picker, so the
// chips here match the picker's.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
const PROJECT_COLORS = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
function spaceColors() {
  const ids = new Set(spaces().map((p) => p.id));
  const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
  let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
  for (const p of spaces()) {
    if (kept[p.id] || p.name === "~") continue;
    const uses = (c) => Object.values(kept).filter((v) => v === c).length;
    kept[p.id] = PROJECT_COLORS.reduce((best, c) => (uses(c) < uses(best) ? c : best));
    changed = true;
  }
  if (changed) setShared("space.colors", kept);
  return kept;
}
function spaceColor(t, p) {
  if (p.name === "~") return t.dim;
  const c = spaceColors()[p.id] ?? PROJECT_COLORS[0];
  return c.startsWith("#") ? c : (MARK[c] ?? t[c]);
}

// The picker's status glyph: working spins, idle is a ring, others a dot.
function statusGlyph(t, st) {
  if (st === "working") return svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900);
  return div().flex_none().text_size(11).text_color(t[st] ?? t.dim).child(st === "idle" ? "○" : st ? "●" : "·");
}

// Keeps a press on a control from reaching the bar (window drag, tab press).
const stop = (_e, cx) => cx.stop_propagation();

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Herdr copies a mouse selection on release (copy_on_select) but says nothing.
// Watch the focused terminal's selection; once it stops moving, compare it with
// the clipboard and post a toast when they match. Herdr has no copy event, so
// the clipboard is checked only while a fresh selection is waiting (at most
// GIVE_UP_MS), never in the background.

const TICK_MS = 100;
const GIVE_UP_MS = 5000;
const MAX_ROWS = 128; // terminalRows reads at most this many rows per call
const PREVIEW_CHARS = 60;

const squash = (s) => s.replace(/\s+/g, "");

// Without a UTF-8 locale pbpaste turns non-ASCII text into "?".
async function readClipboard() {
  const r = await exec("/usr/bin/env", ["LANG=en_US.UTF-8", "pbpaste"]).catch(() => null);
  return r?.stdout ?? "";
}

// Like a tmux status line showing the clipboard: poll it and redraw only on change.
const CLIP_POLL_MS = 1000;
const CLIP_TOOLTIP_LINES = 8;

function watchClipboard(view, cx) {
  cx.spawn(async (cx) => {
    for (;;) {
      const clip = await readClipboard();
      if (clip !== view.clip) { view.clip = clip; cx.notify(); }
      await cx.sleep(CLIP_POLL_MS);
    }
  });
}

function selectedText(terminal, sel) {
  const [a, b] = sel.start.row < sel.end.row || (sel.start.row === sel.end.row && sel.start.col <= sel.end.col)
    ? [sel.start, sel.end] : [sel.end, sel.start];
  const read = terminalRows(terminal, a.row, Math.min(b.row - a.row + 1, MAX_ROWS));
  if (!read) return null;
  return read.rows.map((r, i) => {
    let col = 0;
    return r.cells.filter((c) => {
      const at = col;
      col += c.wide ? 2 : 1;
      return (i > 0 || at >= a.col) && (a.row + i < b.row || at <= b.col);
    }).map((c) => c.text).join("");
  }).join("\n");
}

function watchCopies(cx) {
  cx.spawn(async (cx) => {
    let key = null, since = 0, done = true;
    for (;;) {
      await cx.sleep(TICK_MS);
      const f = focused();
      const terminal = f?.shown ?? f?.terminal;
      const sel = terminal ? f.selection : null;
      const next = sel ? `${terminal}:${sel.start.row},${sel.start.col}-${sel.end.row},${sel.end.col}` : null;
      if (next !== key) { key = next; since = Date.now(); done = !sel; continue; }
      if (done) continue;
      if (Date.now() - since > GIVE_UP_MS) { done = true; continue; }
      const want = selectedText(terminal, sel);
      if (want === null || !squash(want)) { done = true; continue; }
      const clip = await readClipboard();
      // A selection over MAX_ROWS rows is compared by its first rows only.
      if (!squash(clip).startsWith(squash(want))) continue;
      done = true;
      const lines = clip.replace(/\n+$/, "").split("\n").length;
      const first = clip.trim().split("\n", 1)[0];
      const preview = first.length > PREVIEW_CHARS ? `${first.slice(0, PREVIEW_CHARS)}…` : first;
      notify({ title: lines > 1 ? `Copied ${lines} lines` : "Copied", body: preview, level: "success", timeout: 1500 });
    }
  });
}

// The layout places this mod twice: the tab bar on top, and with
// props { status: true } the status bar at the bottom.
export default class Tabs extends View {
  init(_props, cx) {
    this.status = Boolean(props()?.status);
    if (this.status) {
      this.clip = "";
      watchCopies(cx);
      watchClipboard(this, cx);
      return;
    }
    this.pressed = null;
    this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "move-left") this.moveTab(-1);
        else if (c === "move-right") this.moveTab(1);
        cx.notify();
      }
    });
  }

  // "my-tabs.move-left" / "my-tabs.move-right" in keys.json shift the active tab.
  moveTab(by) {
    const space = spaces().find((s) => s.active);
    const tab = space?.tabs?.find((t) => t.active);
    if (!tab) return;
    const index = Math.min(Math.max(tab.index + by, 1), space.tabs.length);
    if (index !== tab.index) run("tab.move", { id: tab.id, index });
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  // Bottom bar: each space's agent status on the left, the clipboard on the right.
  renderStatus() {
    const t = theme();
    const clipLines = this.clip.replace(/\n+$/, "").split("\n");
    const clipFirst = clipLines.find(l => l.trim())?.trim().replace(/\s+/g, " ") ?? "";
    const clipChip = h_flex().id("clipboard").h(26).px(8).gap(6).flex_none().max_w(320).items_center().rounded(6)
      .text_size(12).text_color(t.muted).bg(t.surface)
      .tooltip(clipLines.slice(0, CLIP_TOOLTIP_LINES).join("\n") + (clipLines.length > CLIP_TOOLTIP_LINES ? "\n…" : ""))
      .child(svg("mods/workspace-chrome/files.svg").size(13).flex_none().text_color(t.dim))
      .child(div().min_w(0).truncate().child(clipFirst))
      .when(clipLines.length > 1, el => el.child(div().flex_none().text_color(t.dim).child(`+${clipLines.length - 1}`)));
    // One chip per space, in sidebar order, with its agents' status; click to switch.
    const spaceStatus = (p) => h_flex().id(`st-${p.id}`).h(24).pl(4).pr(6).gap(4).flex_none().items_center().rounded(6)
      .border(1).border_color(p.active ? t.border : t.chrome).bg(p.active ? t.raised : t.chrome)
      .hover(s => s.bg(t.hover)).tooltip(p.name).on_mouse_down("left", stop)
      .on_click(() => {
        run("space.select", { id: p.id });
        if (shared("layout") === "agent-conductor") run("layout.switch", { name: "my-main" });
      })
      .child(h_flex().size(16).rounded(4).bg(spaceColor(t, p)).items_center().justify_center().text_size(9.5).font_bold().text_color("#ffffff").child([...p.name][0]?.toUpperCase() ?? "?"))
      .child(statusGlyph(t, p.status));
    return h_flex().size_full().min_w(0).px(10).gap(8).items_center().bg(t.chrome).border_t(1).border_color(t.border)
      .child(h_flex().flex_1().min_w(0).gap(2).items_center().children(spaces().map(spaceStatus)))
      .when(Boolean(clipFirst), el => el.child(clipChip));
  }

  render() {
    if (this.status) return this.renderStatus();
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    // The current space's color marks the bar, so you can tell where you are.
    const here = space ? spaceColor(t, space) : t.border;
    // The active tab takes the focused pane header's color (my-pane's TINT_FOCUSED
    // over the terminal background), so the two read as one piece.
    const mix = (a, b, k) => "#" + [1, 3, 5].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * k + parseInt(b.slice(i, i + 2), 16) * (1 - k)).toString(16).padStart(2, "0")).join("");
    const hex = (c) => /^#[0-9a-f]{6}$/i.test(c);
    const activeBg = hex(here) && hex(t.background) ? mix(here, t.background, 0x66 / 255) : t.raised;
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const pane = panes().find(p => p.tab === c.id && p.program?.agent) ?? panes().find(p => p.tab === c.id);
      const program = pane?.program;
      const title = pane?.title && !/^t\d+$/.test(pane?.title) ? pane.title : null;
      const name = c.named ? c.name
        : pane?.program?.shell ? program?.name || title || String(c.index)
        : title || program?.name || String(c.index);
      return h_flex().id(`tab-${c.id}`).h(31).px(10).gap(7).rounded_t(7).items_center().flex_none().text_size(12.8)
        .bg(c.active ? activeBg : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), w = window();
    // The bar spans the whole window top: always leave room for the traffic lights.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom)
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    this.syncPanel(space, panel, body, enabled);
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        }).child(svg(icon).size(14)).child(label);
    };
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => { if (Math.abs(e.delta.y) >= 1) run(e.delta.y > 0 ? "tab.prev" : "tab.next"); })
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_end().gap(3).overflow_x_scrollbar().children(shown.map(item)))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/my-tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/my-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/my-tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
