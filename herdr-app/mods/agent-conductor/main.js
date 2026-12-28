// Agent conductor: talk to one conductor agent that hands work to other agents, with a
// canvas beside it that the conductor draws on.
//
// The layout places this mod in three ways:
// - props { indicator: true }: a status bar item in both my-main and agent-conductor.
//   It shows what the agents are doing and owns "agent-conductor.toggle" (keys.json),
//   which switches between the previous layout and agent-conductor.
// - props { peek: address }: the title bar of a floating window that shows one
//   agent's terminal.
// - no props: the canvas in agent-conductor, beside the conductor's terminal. It starts
//   the conductor when none is running, puts its terminal block back when Herdr
//   dropped it, and renders the conductor's canvas file (see CANVAS below).
//   With no canvas file it shows the agents and the board. User tasks stay
//   visible independently of the custom canvas.
//
// The conductor is the herdr-core terminal named "conductor". It is started with
// coding-agent/skills/agent-conductor/scripts/spawn in the dotfiles (found through
// this file's symlink), which picks the tool from ~/.config/agent-conductor/config,
// and is told to follow that skill's SKILL.md.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { terminals, agents, run, theme, props, shared, nextCommand, exec as runArgv, appHome, home, checking, watchFolder, readTextFile, openOverlay, closeOverlay, layout } from "herdr";

const CONDUCTOR = "conductor";
const LAYOUT = "agent-conductor";
// The conductor's terminal block, as in layouts/agent-conductor.json.
const BLOCK = { id: "conductor-agent", type: "block", content: { terminal: CONDUCTOR }, size: { weight: 1 }, min: 360, background: "background" };

// The canvas is Markdown that the conductor writes to
// ~/.local/state/agent-conductor/canvas.md. Fenced blocks with these languages are
// drawn live instead of shown as code:
//   ```herdr-agents```        every agent but the conductor
//   ```herdr-board```         the board file
//   ```herdr-tasks```         the user tasks file (prepended when not placed explicitly)
//   ```herdr-image```         "<file> [height]": an image the conductor saved
//                             in ~/.config/herdr-app/mods/agent-conductor/canvas/
const DEFAULT_CANVAS = "```herdr-agents\n```\n\n### Board\n\n```herdr-board\n```\n";
const FENCE = /^```(herdr-[a-z]+)[^\n]*\n([\s\S]*?)^```[ \t]*$/gm;

function parts(markdown) {
  const out = [];
  let at = 0;
  for (const m of markdown.matchAll(FENCE)) {
    if (m.index > at) out.push({ kind: "markdown", text: markdown.slice(at, m.index) });
    out.push({ kind: m[1], body: m[2].trim() });
    at = m.index + m[0].length;
  }
  if (at < markdown.length) out.push({ kind: "markdown", text: markdown.slice(at) });
  return out.filter((p) => p.kind !== "markdown" || p.text.trim());
}

function ago(ms) {
  if (!ms) return "";
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function short(path) {
  if (!path) return "";
  const h = home();
  return path === h ? "~" : path.startsWith(h + "/") ? "~" + path.slice(h.length) : path;
}

function live() {
  return terminals().filter((t) => t.state === "live");
}

function conductorTerminal() {
  return live().find((t) => t.name === CONDUCTOR) ?? null;
}

// Agents split into the conductor's workers and everything else.
function groups() {
  const all = live();
  const conductor = all.find((t) => t.name === CONDUCTOR) ?? null;
  const agents = all.filter((t) => t.status && t !== conductor);
  const workers = conductor ? agents.filter((t) => t.parent === conductor.address) : [];
  const others = agents.filter((t) => !workers.includes(t));
  return { conductor, workers, others };
}

function counts(list) {
  const c = { working: 0, blocked: 0, done: 0, idle: 0 };
  for (const t of list) if (t.status in c) c[t.status] += 1;
  return c;
}

async function dotfiles() {
  const link = await runArgv("readlink", [`${appHome()}/mods/agent-conductor/main.js`]);
  const main = link.stdout.trim();
  if (!main) throw new Error("mods/agent-conductor/main.js is not a symlink into the dotfiles");
  return main.replace(/\/herdr-app\/mods\/agent-conductor\/main\.js$/, "");
}

export default class Conductor extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (p.peek) return; // the title bar of a peek window
    this.indicator = Boolean(p.indicator);
    if (this.indicator) {
      cx.spawn(async (cx) => {
        for (;;) {
          const c = await nextCommand();
          if (c === "toggle") this.toggle();
          cx.notify();
        }
      });
      return;
    }
    this.board = "";
    this.tasks = "";
    this.canvas = "";
    this.starting = false;
    this.error = null;
    if (checking()) return;
    this.state = `${home()}/.local/state/agent-conductor`;
    cx.spawn(async (cx) => {
      try {
        this.root = await dotfiles();
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      if (!conductorTerminal()) await this.start(cx);
      else if (this.ensureBlock()) cx.timer.after(300, () => this.focusConductor());
      cx.notify();
    });
    this.watchState(cx);
  }

  // When the conductor's program ends, Herdr drops its terminal block from
  // the layout and saves the file without it. Put the block back, before
  // the canvas. Returns "present", "added", or null when the layout has no
  // conductor-body to put it in.
  ensureBlock() {
    const tree = JSON.parse(JSON.stringify(layout() ?? null));
    const find = (n, id) => (n?.id === id ? n : (n?.children ?? []).map((c) => find(c, id)).find(Boolean) ?? null);
    if (find(tree, BLOCK.id)) return "present";
    const body = find(tree, "conductor-body");
    if (!body) {
      this.error = `The ${LAYOUT} layout has no conductor-body to show the conductor in.`;
      return null;
    }
    body.children = [JSON.parse(JSON.stringify(BLOCK)), ...(body.children ?? [])];
    run("layout.set", { layout: tree });
    return "added";
  }

  // The block names the terminal, so focus it by that name.
  focusConductor() {
    if (conductorTerminal()) run("pane.focus", { terminal: CONDUCTOR });
  }

  // After a (re)start: show the new conductor in its block.
  attach(cx) {
    const block = this.ensureBlock();
    if (!block) return;
    // An existing block gave up attaching while "conductor" did not exist;
    // a block just put back attaches on its own.
    if (block === "present") run("layout.hide", { id: BLOCK.id });
    cx.timer.after(300, () => {
      if (block === "present") run("layout.show", { id: BLOCK.id });
      this.focusConductor();
    });
  }

  toggle() {
    const now = shared("layout");
    if (now === LAYOUT) {
      run("layout.switch", { name: localStorage.getItem("back") || "my-main" });
    } else {
      if (now) localStorage.setItem("back", now);
      run("layout.switch", { name: LAYOUT });
    }
  }

  async start(cx) {
    if (this.starting || !this.root) return;
    this.starting = true;
    this.error = null;
    cx.notify();
    const skill = `${this.root}/coding-agent/skills/agent-conductor/SKILL.md`;
    const intro = `あなたはコンダクター（agent-conductor）です。まず ${skill} を読み、その指示に従ってください。読み終えたら前提の確認をして、短く挨拶してユーザーの指示を待ってください。`;
    try {
      const r = await runArgv(`${this.root}/coding-agent/skills/agent-conductor/scripts/spawn`,
        [CONDUCTOR, "--role", "conductor", "--cwd", home(), "--no-parent", "--keep", "--task", intro],
        { timeout: 180000 });
      if (r.code === 3) this.error = "The conductor is waiting on a dialog: answer it, then ask it to read the agent-conductor skill.";
      else if (r.code !== 0) this.error = r.stderr.trim() || `spawn exited ${r.code}`;
    } catch (e) {
      this.error = String(e?.message ?? e);
    }
    if (conductorTerminal()) this.attach(cx);
    this.starting = false;
    cx.notify();
  }

  watchState(cx) {
    cx.spawn(async (cx) => {
      await runArgv("mkdir", ["-p", this.state, `${appHome()}/mods/agent-conductor/canvas`]);
      for (;;) {
        this.board = (await readTextFile(`${this.state}/board.md`)) ?? "";
        this.tasks = (await readTextFile(`${this.state}/tasks.md`)) ?? "";
        this.canvas = (await readTextFile(`${this.state}/canvas.md`)) ?? "";
        cx.notify();
        await watchFolder(this.state);
      }
    });
  }

  // A click goes to the agent's pane in the normal layout, or opens its
  // terminal in a floating window when it has no pane (a sub-agent).
  open(a) {
    const pane = agents().find((x) => x.address === a.address)?.pane;
    if (!pane) return this.window(a);
    run("layout.switch", { name: localStorage.getItem("back") || "my-main" });
    run("pane.focus", { pane });
  }

  window(a) {
    openOverlay({
      kind: "window", key: `conductor-peek-${a.address}`, width: 760, height: 480,
      layout: {
        type: "column", children: [
          { type: "block", size: { px: 28 }, content: { mod: "agent-conductor", props: { peek: a.address } } },
          { type: "block", content: { terminal: a.address } },
        ],
      },
    });
  }

  glyph(t, status) {
    if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900);
    if (!status) return div().w(12).flex_none();
    return div().w(12).flex_none().text_size(11).text_color(t[status] ?? t.dim).child(status === "idle" ? "○" : "●");
  }

  row(t, a, since) {
    const msg = a.report?.msg ?? "";
    return v_flex().id(`conductor-row-${a.address}`).px(10).py(6).gap(2).rounded(6)
      .when(a.status === "blocked", (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .on_click(() => this.open(a))
      .child(h_flex().gap(8).items_center()
        .child(this.glyph(t, a.status))
        .child(div().text_color(t.foreground).font_semibold().truncate().child(a.name ?? a.title ?? a.address))
        .child(div().text_size(11).text_color(t.dim).child(a.address))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child(ago(since[a.address]))))
      .child(div().pl(20).text_size(11).text_color(t.muted).truncate().child(`${a.report?.app ?? a.agent ?? ""} · ${a.where ?? short(a.cwd)}`))
      .when(Boolean(msg), (el) => el.child(div().pl(20).text_size(11).text_color(a.status === "blocked" ? t.blocked : t.dim).truncate().child(msg)));
  }

  section(t, title, list, empty) {
    const since = Object.fromEntries(agents().map((x) => [x.address, x.since]));
    return v_flex().gap(2)
      .child(div().px(10).pt(10).pb(4).text_size(11).font_semibold().text_color(t.dim).child(`${title} ${list.length || ""}`))
      .children(list.length ? list.map((a) => this.row(t, a, since))
        : [div().px(10).py(4).text_size(11).text_color(t.dim).child(empty)]);
  }

  renderIndicator(t) {
    const { conductor, workers, others } = groups();
    const c = counts([...workers, ...others]);
    const on = shared("layout") === LAYOUT;
    const part = (n, word, color) => (n ? div().text_color(color).child(`${n} ${word}`) : null);
    return h_flex().id("conductor-indicator").size_full().px(10).gap(8).items_center().justify_end()
      .text_size(11).text_color(t.dim).bg(t.chrome)
      .on_click(() => this.toggle())
      .children([
        part(c.blocked, "blocked", t.blocked),
        part(c.done, "done", t.done),
        part(c.working, "working", t.working),
      ].filter(Boolean))
      .child(div().text_color(on ? t.accent : conductor ? t.foreground : t.dim)
        .child(on ? "● CONDUCTOR" : conductor ? `CONDUCTOR ${conductor.status ?? ""}`.trim() : "CONDUCTOR off"));
  }

  renderPeekBar(t, p) {
    const a = live().find((x) => x.address === p.peek);
    return h_flex().id("conductor-peekbar").size_full().px(10).gap(8).items_center().bg(t.chrome)
      .text_size(11).text_color(t.muted)
      .child(this.glyph(t, a?.status))
      .child(div().flex_1().truncate().child(`${a?.name ?? p.peek} · ${short(a?.cwd)}`))
      .child(div().id("conductor-peek-close").px(6).rounded(4).hover((s) => s.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => closeOverlay(p.overlay))
        .child("×"));
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    if (p.peek) return this.renderPeekBar(t, p);
    if (this.indicator) return this.renderIndicator(t);
    const { conductor, workers, others } = groups();
    const head = h_flex().px(10).py(8).gap(8).items_center().border_b(1).border_color(t.border)
      .child(this.glyph(t, conductor?.status))
      .child(div().font_semibold().text_color(t.foreground).child("Conductor"))
      .child(div().text_size(11).text_color(t.dim).child(conductor ? `${conductor.report?.app ?? ""} · ${conductor.address}` : this.starting ? "starting…" : "not running"))
      .child(div().flex_1())
      .when(Boolean(this.canvas.trim()), (el) => el.child(div().id("conductor-reset").px(8).py(2).rounded(4)
        .text_size(11).text_color(t.muted).hover((s) => s.bg(t.hover))
        .on_click(() => { runArgv("rm", ["-f", `${this.state}/canvas.md`]); })
        .child("Reset")))
      .when(!conductor && !this.starting, (el) => el.child(div().id("conductor-start").px(8).py(2).rounded(4).bg(t.solid)
        .text_size(11).text_color(t.solid_foreground)
        .on_click((_e, cx) => { cx.spawn(async (cx) => this.start(cx)); })
        .child("Start")));
    const markdown = this.canvas.trim() ? this.canvas : DEFAULT_CANVAS;
    const canvasParts = parts(markdown);
    if (!canvasParts.some((p) => p.kind === "herdr-tasks")) canvasParts.unshift({ kind: "herdr-tasks", body: "" });
    return v_flex().size_full().bg(t.chrome).text_size(12)
      .child(head)
      .when(Boolean(this.error), (el) => el.child(div().px(10).py(6).text_size(11).text_color(t.blocked).child(this.error)))
      .child(v_flex().id("conductor-canvas").flex_1().overflow_y_scrollbar().px(14).py(10).gap(10)
        .children(canvasParts.map((p, i) => this.part(t, p, i, { workers, others }))));
  }

  part(t, p, i, { workers, others }) {
    if (p.kind === "markdown") return div().text_color(t.foreground).child(TextView.markdown(`conductor-md-${i}`, p.text));
    if (p.kind === "herdr-agents") return this.section(t, "Agents", [...workers, ...others], "No agents");
    if (p.kind === "herdr-tasks") {
      return div().text_color(t.foreground).child(this.tasks.trim() ? TextView.markdown(`conductor-tasks-${i}`, this.tasks)
        : div().text_color(t.dim).child("依頼タスクはまだ記録されていません。コンダクターが依頼と進捗をここに記録します。"));
    }
    if (p.kind === "herdr-board") {
      return div().text_color(t.foreground).child(this.board.trim() ? TextView.markdown(`conductor-board-${i}`, this.board)
        : div().text_color(t.dim).child("The conductor keeps its work board here."));
    }
    if (p.kind === "herdr-image") {
      const [file, height] = p.body.split(/\s+/);
      if (!file || file.includes("..")) return div().text_color(t.blocked).child(`bad image: ${p.body}`);
      return image(`mods/agent-conductor/canvas/${file}`).w_full().h(Number(height) || 240);
    }
    return div().text_color(t.dim).child(`unknown block: ${p.kind}`);
  }
}
