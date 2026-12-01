"""Shared helpers for lark-phone-channel: run lark-cli, find the owner / bot / default chat, format times.

Nothing personal lives in this repository: the owner's open_id, the bot's app id and the default chat (the bot's
p2p chat with the owner) are found from the local lark-cli login on first use and cached in
~/.config/lark-phone-channel/config.json (override the path with $LARK_PHONE_CHANNEL_CONFIG).
"""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import subprocess
from pathlib import Path

CONFIG = Path(os.environ.get("LARK_PHONE_CHANNEL_CONFIG",
                             Path.home() / ".config" / "lark-phone-channel" / "config.json"))
ENV = dict(os.environ, LARKSUITE_CLI_NO_UPDATE_NOTIFIER="1", LARKSUITE_CLI_NO_SKILLS_NOTIFIER="1")
ENV["PATH"] = os.pathsep.join([str(Path.home() / ".local" / "bin"), "/opt/homebrew/bin", "/usr/local/bin",
                               ENV.get("PATH", "")])
LOCAL_TZ = dt.datetime.now().astimezone().tzinfo or dt.timezone.utc   # the machine's; the config's "tz" wins


def set_tz(name: str | None) -> None:
    """Times shown to the owner: $LARK_PHONE_CHANNEL_TZ, else the config's "tz", else the machine's time zone."""
    global LOCAL_TZ
    name = os.environ.get("LARK_PHONE_CHANNEL_TZ") or name
    if not name:
        return
    try:
        from zoneinfo import ZoneInfo
        LOCAL_TZ = ZoneInfo(name)
    except Exception:  # noqa: BLE001  (unknown name or no tz database: keep the machine's)
        pass


class LarkError(RuntimeError):
    pass


def lark(*args: str, cwd: str | None = None, timeout: float = 60, fmt: bool = True) -> dict:
    """Run lark-cli and return its JSON envelope; raise LarkError when the call fails."""
    cmd = ["lark-cli", *args] + (["--format", "json"] if fmt else [])
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, env=ENV, cwd=cwd, timeout=timeout)
    except FileNotFoundError as exc:
        raise LarkError("lark-cli not found (expected in ~/.local/bin or on PATH)") from exc
    except subprocess.TimeoutExpired as exc:
        raise LarkError(f"lark-cli {' '.join(args[:2])}: no answer in {timeout:.0f} s") from exc
    out = p.stdout.strip() or p.stderr.strip()
    try:
        d = json.loads(out)
    except ValueError:
        raise LarkError(f"lark-cli {' '.join(args[:2])}: rc={p.returncode} {out[:300]}") from None
    if p.returncode != 0 or d.get("ok") is False:
        err = d.get("error") or {}
        hint = f" (hint: {err['hint']})" if err.get("hint") else ""
        raise LarkError(f"{err.get('type', 'error')}: {err.get('message', out[:300])}{hint}")
    return d


def whoami() -> dict:
    return lark("whoami", fmt=False)


def discover() -> dict:
    """The owner (the logged-in lark-cli user), the app's bot, and the bot's p2p chat with the owner if it exists."""
    who = whoami()
    owner = who.get("onBehalfOf") or {}
    if not owner.get("openId"):
        raise LarkError("lark-cli has no user login on this machine: run `lark-cli auth login` (see lark-shared)")
    cfg = {"owner_open_id": owner["openId"], "owner_name": owner.get("userName") or "owner",
           "app_id": who.get("appId"), "default_chat": None}
    token = None
    for _ in range(20):                                  # at most 2,000 p2p chats
        args = ["im", "+chat-list", "--as", "user", "--types", "p2p", "--page-size", "100"]
        d = lark(*args, *(["--page-token", token] if token else []))
        data = d.get("data") or {}
        for chat in data.get("items") or data.get("chats") or []:
            if chat.get("p2p_target_type") != "bot":
                continue
            msgs = (lark("im", "+chat-messages-list", "--as", "user", "--chat-id", chat["chat_id"], "--order", "desc",
                         "--page-size", "20", "--no-reactions").get("data") or {}).get("messages") or []
            if any((m.get("sender") or {}).get("id") == cfg["app_id"] for m in msgs):
                cfg["default_chat"] = chat["chat_id"]
                return cfg
        token = data.get("page_token")
        if not data.get("has_more") or not token:
            break
    return cfg


def load_config(refresh: bool = False) -> dict:
    old = json.loads(CONFIG.read_text(encoding="utf-8")) if CONFIG.exists() else {}
    if old and not refresh:
        cfg = old
    else:
        cfg = discover()
        if old.get("tz"):
            cfg["tz"] = old["tz"]                         # a rediscovery keeps the chosen time zone
        save_config(cfg)
    set_tz(cfg.get("tz"))
    return cfg


def save_config(cfg: dict) -> None:
    CONFIG.parent.mkdir(parents=True, exist_ok=True)
    CONFIG.write_text(json.dumps(cfg, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


def parse_create_time(s: str) -> dt.datetime | None:
    """lark-cli's create_time: 'YYYY-MM-DD HH:MM' in UTC, minute resolution."""
    try:
        return dt.datetime.strptime((s or "")[:16], "%Y-%m-%d %H:%M").replace(tzinfo=dt.timezone.utc)
    except ValueError:
        return None


def iso_utc(t: dt.datetime) -> str:
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def local_str(t: dt.datetime) -> str:
    return t.astimezone(LOCAL_TZ).strftime("%m-%d %H:%M %Z")


def message_text(m: dict, limit: int = 2000) -> str:
    c = m.get("content")
    c = c if isinstance(c, str) else json.dumps(c, ensure_ascii=False)
    c = re.sub(r"\s*\n\s*", " / ", c or "").strip()
    return c if len(c) <= limit else c[:limit] + " …(cut)"


def _ppid(pid: int) -> int | None:
    try:
        stat = Path(f"/proc/{pid}/stat").read_text()
        return int(stat.rsplit(")", 1)[1].split()[1])
    except (OSError, ValueError, IndexError):
        return None


def _cmdline(pid: int) -> list[str]:
    try:
        return [a for a in Path(f"/proc/{pid}/cmdline").read_bytes().decode(errors="replace").split("\0") if a]
    except OSError:
        return []


def ancestors(pid: int) -> list[int]:
    out, seen = [], set()
    while pid and pid > 1 and pid not in seen:
        seen.add(pid)
        out.append(pid)
        pid = _ppid(pid) or 0
    return out


def session_of(pid: int) -> str:
    """Best effort: the Claude Code session a process belongs to (title from its transcript), else '?'."""
    for a in ancestors(pid):
        for arg in _cmdline(a):
            m = re.match(r"--resume=([0-9a-f-]{36})$", arg) or re.match(r"--session-id=([0-9a-f-]{36})$", arg)
            if m:
                sid = m.group(1)
                for f in (Path.home() / ".claude" / "projects").glob(f"*/{sid}.jsonl"):
                    title = None
                    try:
                        with open(f, encoding="utf-8", errors="replace") as fh:
                            for line in fh:
                                if '"custom-title"' in line or '"ai-title"' in line:
                                    try:
                                        d = json.loads(line)
                                    except ValueError:
                                        continue
                                    title = d.get("customTitle") or d.get("title") or title
                    except OSError:
                        pass
                    if title:
                        return f"「{title}」 ({sid[:8]})"
                return f"session {sid[:8]}"
    return "?"


def other_watchers(chat: str) -> list[tuple[int, str]]:
    """Processes of this user, outside our own process tree, running a shell script that names this chat id
    (older hand-written watchers such as fisher_watch.sh). Linux only: an empty list elsewhere."""
    proc = Path("/proc")
    if not proc.is_dir():
        return []
    mine = set(ancestors(os.getpid()))
    uid = os.getuid()
    found = []
    for d in proc.iterdir():
        if not d.name.isdigit() or int(d.name) in mine:
            continue
        try:
            if d.stat().st_uid != uid:
                continue
        except OSError:
            continue
        for arg in _cmdline(int(d.name)):
            for path in re.findall(r"(/[^\s'\"]+\.sh)\b", arg):
                try:
                    if chat in Path(path).read_text(errors="replace")[:65536]:
                        found.append((int(d.name), path))
                except OSError:
                    pass
    # keep the innermost process of each script (a `bash -c '... x.sh'` wrapper and `bash x.sh` both match)
    keep = {}
    for pid, path in sorted(found):
        keep[path] = pid
    return [(pid, path) for path, pid in keep.items()]
