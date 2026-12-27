"""Session index for the my-sessions herdr-app mod.

Prints JSON on stdout:

  sessions.py list                 past sessions of Claude Code, Codex and OpenCode,
                                   each with the live herdr-core terminal running it
  sessions.py messages SRC ID      the last messages of one session
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from transcripts import epoch_seconds, get_messages, list_transcripts  # noqa: E402

AGENTS = {"claude-code": "claude", "claude": "claude", "codex": "codex", "opencode": "opencode"}
_CODEX_ROLLOUT = re.compile(r"rollout-.*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$")


def _run(argv: list[str], timeout: float = 5.0) -> str:
    try:
        done = subprocess.run(argv, capture_output=True, text=True, timeout=timeout, check=False)
    except (OSError, subprocess.SubprocessError):
        return ""
    return done.stdout if done.returncode == 0 else ""


def _hc() -> str:
    return shutil.which("hc") or str(Path.home() / ".local/bin/hc")


def _source(terminal: dict) -> str:
    status = terminal.get("status")
    app = status.get("app") if isinstance(status, dict) else terminal.get("agent")
    if isinstance(app, str) and app in AGENTS:
        return AGENTS[app]
    agent = terminal.get("agent")
    return AGENTS.get(agent, "") if isinstance(agent, str) else ""


def _claude_session(pid: int) -> tuple[str, str]:
    """Claude Code writes ~/.claude/sessions/<pid>.json with the current session id."""
    root = Path(os.environ.get("CLAUDE_CONFIG_DIR", Path.home() / ".claude"))
    try:
        data = json.loads((root / "sessions" / f"{pid}.json").read_text())
    except (OSError, ValueError):
        return "", ""
    sid = data.get("sessionId") if isinstance(data, dict) else None
    name = data.get("name") if isinstance(data, dict) else None
    return (sid if isinstance(sid, str) else "", name if isinstance(name, str) else "")


def _codex_session(pid: int) -> str:
    """Codex keeps its rollout file open while it runs."""
    for line in _run(["lsof", "-a", "-p", str(pid), "-Fn"]).splitlines():
        match = _CODEX_ROLLOUT.search(line)
        if match:
            return match.group(1)
    return ""


def live_terminals() -> list[dict]:
    """Agent terminals herdr-core runs now, with the session each one has open."""
    hc = _hc()
    try:
        listed = json.loads(_run([hc, "ls", "--json"]) or "{}").get("terminals", [])
    except ValueError:
        return []
    out = []
    for item in listed:
        if not isinstance(item, dict) or item.get("state") != "live" or not _source(item):
            continue
        try:
            terminal = json.loads(_run([hc, "get", item["address"], "--json"]) or "{}")
        except ValueError:
            continue
        source = _source(terminal) or _source(item)
        foreground = terminal.get("foreground") if isinstance(terminal.get("foreground"), dict) else {}
        pid = foreground.get("pid")
        sid, name = "", ""
        if isinstance(pid, int):
            if source == "claude":
                sid, name = _claude_session(pid)
            elif source == "codex":
                sid = _codex_session(pid)
        status = terminal.get("status") if isinstance(terminal.get("status"), dict) else {}
        out.append({
            "address": item["address"], "source": source, "session_id": sid,
            "cwd": foreground.get("cwd") or terminal.get("cwd") or "",
            "title": name or terminal.get("title") or "",
            "status": status.get("state") or item.get("status") or "",
            "since": terminal.get("status_ms"),
        })
    return out


def _epoch_ms(value) -> int:
    seconds = epoch_seconds(value)
    return int(seconds * 1000) if seconds is not None else 0


def sessions(limit: int = 300) -> list[dict]:
    history = list_transcripts(limit=limit)
    live = live_terminals()
    by_id = {(t["source"], t["session_id"]): t for t in live if t["session_id"]}
    used: set[str] = set()
    rows = []
    for item in history:
        terminal = by_id.get((item["source"], item["session_id"]))
        if terminal:
            used.add(terminal["address"])
        rows.append({
            "source": item["source"], "session_id": item["session_id"],
            "title": (terminal or {}).get("title") or " ".join(item["title"].split())[:200],
            "cwd": item["cwd"] or (terminal or {}).get("cwd", ""),
            "updated": _epoch_ms(item["updated_at"]),
            "address": terminal["address"] if terminal else None,
        })
    # OpenCode keeps no per-process trace: give a live OpenCode terminal the
    # newest OpenCode session of its folder.
    for terminal in live:
        if terminal["address"] in used or terminal["source"] != "opencode":
            continue
        row = next((r for r in rows if r["source"] == "opencode" and not r["address"] and r["cwd"] == terminal["cwd"]), None)
        if row:
            row["address"] = terminal["address"]
            used.add(terminal["address"])
    # Live agents whose session isn't on disk yet (just started) still show.
    for terminal in live:
        if terminal["address"] in used:
            continue
        rows.append({
            "source": terminal["source"], "session_id": terminal["session_id"],
            "title": terminal["title"], "cwd": terminal["cwd"],
            "updated": terminal["since"] if isinstance(terminal["since"], int) else 0,
            "address": terminal["address"],
        })
    rows.sort(key=lambda r: r["updated"], reverse=True)
    return rows


def main(argv: list[str]) -> int:
    if argv[:1] == ["list"]:
        json.dump({"sessions": sessions()}, sys.stdout, ensure_ascii=False)
        return 0
    if len(argv) == 3 and argv[0] == "messages":
        json.dump({"messages": get_messages(argv[1], argv[2], limit=12)}, sys.stdout, ensure_ascii=False)
        return 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
