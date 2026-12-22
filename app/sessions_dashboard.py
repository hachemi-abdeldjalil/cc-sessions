#!/usr/bin/env python3
"""cc-sessions: open a dashboard of your Claude Code projects, their recent sessions, and what's left to do.

Usage: cc-sessions [--no-open]
"""
import hashlib, json, re, subprocess, sys, time, webbrowser
from pathlib import Path

ROOT = Path.home() / ".claude" / "projects"
OUT_DIR = Path.home() / ".cache" / "cc-sessions"
# Written by the menu bar app: session id -> key of the reply that was marked done.
DONE_FILE = Path.home() / ".local" / "share" / "cc-sessions" / "done.json"
APP = Path.home() / "Applications" / "CC Sessions.app"
SKIP = ("scratch-workspaces", "claude-mem-observer")  # throwaway folders, not real projects
PER_PROJECT = 20  # newest sessions read per folder; older ones are ignored
ACTIVE_SECS = 48 * 3600  # a session touched in the last 48h counts as active
WAITING_SECS = 7 * 86400  # older unanswered questions stop counting as "waiting"


def text_of(content):
    if isinstance(content, str):
        return content
    return "\n".join(c.get("text", "") for c in content or [] if isinstance(c, dict) and c.get("type") == "text")


def read_session(path):
    title = first_prompt = last_reply = cwd = None
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            # cheap filter: these files are 20MB+, most lines are tool output
            if '"custom-title"' not in line and '"type":"user"' not in line and '"type":"assistant"' not in line:
                continue
            try:
                o = json.loads(line)
            except ValueError:
                continue
            t = o.get("type")
            if t == "custom-title":
                title = o.get("customTitle")
                continue
            if o.get("isSidechain") or o.get("isMeta"):
                continue
            cwd = cwd or o.get("cwd")
            txt = text_of((o.get("message") or {}).get("content")).strip()
            if not txt:
                continue
            if t == "user" and first_prompt is None and not txt.startswith("<"):
                first_prompt = txt
            elif t == "assistant":
                last_reply = txt
    return {"title": title or (first_prompt or "(no prompt)")[:140], "todo": (last_reply or "")[-3000:], "cwd": cwd}


def ask_of(todo):
    """The question Claude ended on, if any: that session is waiting on you."""
    lines = [l for l in todo.splitlines() if l.strip()]
    last = lines[-1].strip() if lines else ""
    return last.replace("**", "") if re.search(r"\?\s*\**$", last) else ""


assert ask_of("Done.\n\nShould I merge it?") == "Should I merge it?"
assert ask_of("Is it live? Yes, it is.") == ""


def apply_done(s, done):
    """A done session waits on nobody, until Claude replies again (its key then differs)."""
    s["key"] = hashlib.sha1(s["todo"].encode("utf-8", "replace")).hexdigest()[:16]
    s["done"] = done.get(s["id"]) == s["key"]
    s["ask"] = "" if s["done"] else ask_of(s["todo"])
    return s


_s = apply_done({"id": "a", "todo": "Merge it?"}, {})
assert _s["ask"] and not _s["done"]
assert apply_done({"id": "a", "todo": "Merge it?"}, {"a": _s["key"]})["ask"] == ""
assert apply_done({"id": "a", "todo": "Merged. Deploy it?"}, {"a": _s["key"]})["ask"] == "Merged. Deploy it?"


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    cache_file = OUT_DIR / "cache.json"
    try:
        cache = json.loads(cache_file.read_text())
    except (OSError, ValueError):
        cache = {}
    try:
        done = json.loads(DONE_FILE.read_text())
    except (OSError, ValueError):
        done = {}
    new_cache, projects = {}, {}

    for d in ROOT.iterdir():
        if not d.is_dir() or any(s in d.name for s in SKIP):
            continue
        files = sorted(d.glob("*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True)[:PER_PROJECT]
        for f in files:
            st = f.stat()
            key = f"{st.st_mtime}:{st.st_size}"
            hit = cache.get(str(f))
            data = hit["data"] if hit and hit["key"] == key else read_session(f)
            new_cache[str(f)] = {"key": key, "data": data}
            # worktree sessions belong to their main project
            path = (data["cwd"] or d.name).split("/.claude/worktrees/")[0]
            if d.name.startswith("ssh-"):
                path = "SSH:" + path  # remote sessions, kept apart from local folders
            projects.setdefault(path, []).append({**data, "id": f.stem, "mtime": st.st_mtime})

    cache_file.write_text(json.dumps(new_cache))
    now = time.time()
    out = []
    waiting = []
    for path, sessions in projects.items():
        sessions.sort(key=lambda s: s["mtime"], reverse=True)
        active = sum(now - s["mtime"] < ACTIVE_SECS for s in sessions)
        name = "SSH · " + (Path(path[4:]).name or "/")[:16] if path.startswith("SSH:") else Path(path).name or path
        for s in sessions:
            apply_done(s, done)
            if s["ask"] and now - s["mtime"] < WAITING_SECS:
                waiting.append({"project": name, "title": s["title"], "ask": s["ask"], "id": s["id"], "mtime": s["mtime"]})
        out.append({"path": path, "name": name, "active": active, "sessions": sessions})

    waiting.sort(key=lambda w: w["mtime"], reverse=True)
    # read by the menu bar app: the count, and live data for its dashboard window
    (OUT_DIR / "summary.json").write_text(json.dumps({"generated": now, "waiting": waiting}))
    (OUT_DIR / "data.json").write_text(json.dumps(out))

    template = (Path(__file__).resolve().parent / "cc_sessions.html").read_text(encoding="utf-8")
    page = OUT_DIR / "sessions.html"
    # </ escaped so a transcript containing "</script>" can't break the page
    page.write_text(template.replace("__DATA__", json.dumps(out).replace("</", "<\\/")), encoding="utf-8")
    print(f"{len(out)} projects -> {page}")
    if "--no-open" not in sys.argv:
        # the app's window is live and can save "Mark done"; the browser page is only a fallback
        if subprocess.run(["open", str(APP), "--args", "--dashboard"], stderr=subprocess.DEVNULL).returncode:
            webbrowser.open(page.as_uri())


if __name__ == "__main__":
    main()
