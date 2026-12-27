// Agent sessions: every Claude Code, Codex and OpenCode session, newest first,
// running ones marked with their status. Type to filter (title, folder, agent),
// ↑/↓ (ctrl+j/k) to pick, Enter to go: a running session's terminal is shown,
// a past one resumes in a new tab of the space working in its folder (or a new
// space there). Tab: only this folder / everything. Esc leaves.
// The right half shows the picked session's last messages.
//
// The index comes from ../../sessions/sessions.py (next to this file in the
// dotfiles), found through this file's symlink.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { agents, spaces, panes, run, exec as runArgv, theme, props, closeOverlay, appHome, home, checking } from "herdr";

const NAMES = { claude: "Claude", codex: "Codex", opencode: "OpenCode" };
const RESUME = {
  claude: (id) => ["claude", "--resume", id],
  codex: (id) => ["codex", "resume", id],
  opencode: (id) => ["opencode", "--session", id],
};
const VISIBLE = 13;
const ROW = 40;

function ago(ms) {
  if (!ms) return "";
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d`;
  return new Date(ms).toISOString().slice(0, 10);
}

function short(path) {
  if (!path) return "";
  const h = home();
  return path === h ? "~" : path.startsWith(h + "/") ? "~" + path.slice(h.length) : path;
}

export default class Sessions extends View {
  init(_props, cx) {
    this.filter = "";
    this.at = 0;
    this.rows = [];
    this.loading = true;
    this.error = null;
    this.messages = {};
    this.shownKey = null;
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    const space = spaces().find((p) => p.active);
    this.here = panes().find((p) => p.focused)?.cwd ?? space?.folder ?? null;
    this.scope = "all";
    this.input = InputState.new({ placeholder: "Find a session…" });
    this.input.on("change", (_e, cx) => { this.filter = this.input.value(); this.at = 0; this.load(cx); cx.notify(); });
    this.input.on("submit", () => this.go(this.visible()[this.at]));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    if (checking()) { this.loading = false; return; }
    cx.spawn(async (cx) => {
      try {
        const link = await runArgv("readlink", [`${appHome()}/mods/my-sessions/main.js`]);
        const main = link.stdout.trim();
        if (!main) throw new Error("mods/my-sessions/main.js is not a symlink into the dotfiles");
        this.script = main.replace(/\/mods\/my-sessions\/main\.js$/, "/sessions/sessions.py");
        const r = await runArgv("python3", [this.script, "list"], { timeout: 20000 });
        if (r.code !== 0) throw new Error(r.stderr.trim() || `sessions.py exited ${r.code}`);
        this.rows = JSON.parse(r.stdout).sessions ?? [];
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      this.loading = false;
      this.load(cx);
      cx.notify();
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  visible() {
    const words = this.filter.toLowerCase().split(/\s+/).filter(Boolean);
    return this.rows.filter((r) => {
      if (this.scope === "here" && this.here && r.cwd !== this.here && !r.cwd.startsWith(this.here + "/")) return false;
      const hay = `${r.title} ${r.cwd} ${NAMES[r.source] ?? r.source}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }

  key(r) {
    return `${r.source}:${r.session_id || r.address}`;
  }

  // Messages of the picked session, read once.
  load(cx) {
    const r = this.visible()[this.at];
    if (!r || !r.session_id || !this.script) return;
    const key = this.key(r);
    if (key in this.messages) return;
    this.messages[key] = null;
    cx.spawn(async (cx) => {
      try {
        const out = await runArgv("python3", [this.script, "messages", r.source, r.session_id]);
        this.messages[key] = out.code === 0 ? JSON.parse(out.stdout).messages ?? [] : [];
      } catch {
        this.messages[key] = [];
      }
      cx.notify();
    });
  }

  go(r) {
    if (!r) return;
    this.close();
    const live = r.address && agents().some((a) => a.address === r.address);
    if (live) return run("agent.focus", { terminal: r.address });
    if (!r.session_id) return;
    const argv = RESUME[r.source](r.session_id);
    // The space already working in that folder, else a new one there.
    const pane = r.cwd && panes().find((p) => p.cwd === r.cwd && p.terminal);
    const space = pane ? spaces().find((s) => s.tabs.some((t) => t.id === pane.tab))
      : spaces().find((s) => s.folder && s.folder === r.cwd && !s.machine);
    if (space) run("tab.new", { space: space.id, folder: r.cwd, argv });
    else if (r.cwd) run("space.new", { folder: r.cwd, argv, machine: "" });
    else run("tab.new", { argv });
  }

  icon(t, source) {
    if (source === "codex") return image("icons/codex.svg").size(16).flex_none();
    return svg(`icons/${source}.svg`).size(16).flex_none().text_color(source === "claude" ? "#d97757" : t.foreground);
  }

  glyph(t, status) {
    if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900);
    if (!status) return div().w(12).flex_none();
    return div().w(12).flex_none().text_size(11).text_color(t[status] ?? t.dim).child(status === "idle" ? "○" : "●");
  }

  render() {
    const t = theme();
    const rows = this.visible();
    this.at = Math.max(0, Math.min(this.at, rows.length - 1));
    const sel = rows[this.at];
    const start = Math.max(0, Math.min(this.at - Math.floor(VISIBLE / 2), rows.length - VISIBLE));
    const status = Object.fromEntries(agents().map((a) => [a.address, a.status]));

    const row = (r, i) => {
      const on = i === this.at;
      const live = r.address && r.address in status;
      return h_flex()
        .id(`ss-${this.key(r)}`)
        .h(ROW)
        .flex_none()
        .px(10)
        .gap(10)
        .items_center()
        .rounded(7)
        .cursor_pointer()
        .when(on, (el) => el.bg(t.hover))
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.at = i; this.go(r); cx.notify(); })
        .child(this.icon(t, r.source))
        .child(
          v_flex().flex_1().min_w(0)
            .child(div().truncate().text_size(12.8).text_color(live ? t.foreground : t.muted).when(live, (d) => d.font_semibold()).child(r.title || "(untitled)"))
            .child(div().truncate().text_size(11).text_color(t.dim).child(short(r.cwd))))
        .child(this.glyph(t, live ? status[r.address] : null))
        .child(div().w(42).flex_none().text_right().text_size(11).text_color(t.dim).child(ago(r.updated)));
    };

    const list = v_flex()
      .id("ss-list")
      .w(460)
      .flex_none()
      .h(VISIBLE * ROW)
      .overflow_hidden()
      .on_scroll_wheel((e, cx) => {
        const step = e.delta.y < 0 ? 1 : e.delta.y > 0 ? -1 : 0;
        this.at = Math.max(0, Math.min(this.at + step, rows.length - 1));
        this.load(cx);
        cx.notify();
      })
      .children(
        this.loading ? [div().p(10).text_color(t.dim).child("Reading sessions…")]
          : this.error ? [div().p(10).text_color(t.blocked).child(this.error)]
          : rows.length === 0 ? [div().p(10).text_color(t.dim).child("No sessions")]
          : rows.slice(start, start + VISIBLE).map((r, k) => row(r, start + k)),
      );

    const messages = sel ? this.messages[this.key(sel)] : undefined;
    const bubble = (m) => v_flex()
      .gap(2)
      .p(8)
      .rounded(7)
      .bg(m.role === "user" ? t.raised : t.background)
      .child(div().text_size(10.5).font_semibold().text_color(m.role === "user" ? t.accent : t.dim).child(m.role === "user" ? "You" : NAMES[sel.source]))
      .child(div().text_size(12).text_color(t.foreground).child(m.text.length > 900 ? m.text.slice(0, 900) + " …" : m.text));
    const shown = messages ?? [];
    const key = sel ? this.key(sel) : null;
    if (key !== this.shownKey && shown.length) {
      this.shownKey = key;
      this.scroll.scroll_to_item(shown.length - 1);
    }
    const preview = v_flex()
      .id("ss-preview")
      .flex_1()
      .min_w(0)
      .h(VISIBLE * ROW)
      .border_l(1)
      .border_color(t.border)
      .pl(14)
      .gap(8)
      .child(sel ? h_flex().gap(8).items_center().text_size(11).text_color(t.dim)
        .child(NAMES[sel.source] ?? sel.source)
        .child(sel.session_id ? sel.session_id.slice(0, 8) : "")
        .child(div().flex_1())
        .child(sel.address && sel.address in status ? "Enter: show" : sel.session_id ? "Enter: resume" : "") : div())
      .child(
        v_flex().id("ss-msgs").flex_1().min_h(0).gap(6).overflow_y_scrollbar().track_scroll(this.scroll)
          .children(
            !sel ? []
              : !sel.session_id ? [div().text_color(t.dim).text_size(12).child("No session id yet")]
              : messages == null ? [div().text_color(t.dim).text_size(12).child("…")]
              : shown.length === 0 ? [div().text_color(t.dim).text_size(12).child("No messages")]
              : shown.map(bubble),
          ),
      );

    return v_flex()
      .id("sessions")
      .track_focus(this.handle)
      .w_full()
      .p(18)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") return this.close();
        if (k === "down" || (k === "j" && e.modifiers.control)) this.at = Math.min(this.at + 1, rows.length - 1);
        else if (k === "up" || (k === "k" && e.modifiers.control)) this.at = Math.max(this.at - 1, 0);
        else if (k === "pagedown" || (k === "d" && e.modifiers.control)) this.at = Math.min(this.at + VISIBLE, rows.length - 1);
        else if (k === "pageup" || (k === "u" && e.modifiers.control)) this.at = Math.max(this.at - VISIBLE, 0);
        else if (k === "tab") { this.scope = this.scope === "all" ? "here" : "all"; this.at = 0; }
        else return;
        this.load(cx);
        cx.stop_propagation();
        cx.notify();
      })
      .child(
        h_flex().items_center().gap(10)
          .child(div().text_size(15).font_semibold().text_color(t.foreground).child("Sessions"))
          .child(div().text_size(11).text_color(t.dim).child(this.scope === "here" ? short(this.here) : "all folders"))
          .child(div().flex_1())
          .child(div().text_size(11).text_color(t.dim).child(`${rows.length}  ·  Tab: ${this.scope === "here" ? "all" : "this folder"}  ·  Esc`)),
      )
      .child(
        h_flex().h(36).flex_none().px(10).gap(8).items_center().rounded(9).border_1().border_color(t.accent).bg(t.background)
          .child(svg("mods/workspace-chrome/search.svg").size(15).text_color(t.dim))
          .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground)),
      )
      .child(h_flex().gap(14).child(list).child(preview));
  }
}
