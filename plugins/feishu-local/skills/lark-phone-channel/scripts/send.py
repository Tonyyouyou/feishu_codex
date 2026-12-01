#!/usr/bin/env python3
"""Send a message to a Feishu/Lark chat as the bot (default: the bot's p2p chat with the owner).

  python3 -I send.py <<'EOF'                      # text from stdin: no shell-quoting trouble
  第一行是结论。
  EOF
  python3 -I send.py --text "短消息"
  python3 -I send.py --markdown < reply.md        # bold, lists and links render on the phone; tables do not
  python3 -I send.py --image /abs/path/plot.png   # or --file /abs/path/report.pdf (text, if any, goes first)
  python3 -I send.py --chat oc_xxx --text "..."   # a group made for this session
  python3 -I send.py --to-owner --text "..."      # first contact: opens the bot's p2p chat and remembers it
  python3 -I send.py --reply-to om_xxx --text "..."  # quote-reply in that message's chat (main chat, not a thread)
  python3 -I send.py --as user --chat oc_xxx ...  # as the owner, only where they said so; prefixed 【Claude 代 <owner> 发】

Prints SENT <message_id> per message. --dry-run prints the requests instead of sending.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import select
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common  # noqa: E402

MAX_TEXT_BYTES = 100_000


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    where = ap.add_mutually_exclusive_group()
    where.add_argument("--chat", help="chat id (oc_...); default: the bot's p2p chat with the owner")
    where.add_argument("--to-owner", action="store_true", help="send to the owner by open_id (first contact)")
    where.add_argument("--reply-to", metavar="OM_ID",
                       help="quote-reply to this message in its own chat (shown in the main chat, not in a thread)")
    ap.add_argument("--as", dest="ident", choices=["bot", "user"], default="bot")
    ap.add_argument("--text", help="message text (default: read stdin when it is not a terminal)")
    ap.add_argument("--markdown", action="store_true", help="send the text as markdown (Feishu post)")
    ap.add_argument("--image", help="image file to send after the text")
    ap.add_argument("--file", help="file to send after the text")
    ap.add_argument("--no-prefix", action="store_true", help="with --as user: leave out the 【Claude 代 … 发】 prefix")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()

    cfg = common.load_config()
    text = a.text
    if text is None and not sys.stdin.isatty():
        # read stdin only when something is there: a tool shell's stdin can be an open pipe that never ends
        ready, _, _ = select.select([sys.stdin], [], [], 0.5)
        if ready:
            text = sys.stdin.read()
    text = (text or "").strip()
    if not text and not a.image and not a.file:
        ap.error("nothing to send: give --text, stdin, --image or --file")
    if a.to_owner and a.ident != "bot":
        ap.error("--to-owner sends as the bot")
    if a.ident == "user" and text and not a.no_prefix:
        prefix = f"【Claude 代 {cfg.get('owner_name', 'owner')} 发】"
        if not text.startswith(prefix):
            text = prefix + text
    if len(text.encode()) > MAX_TEXT_BYTES:
        ap.error(f"text over {MAX_TEXT_BYTES} bytes: write it to a file and send it with --file")

    if a.reply_to:
        target = ["--message-id", a.reply_to]
    elif a.to_owner:
        target = ["--user-id", cfg["owner_open_id"]]
    else:
        chat = a.chat or cfg.get("default_chat")
        if not chat:
            ap.error("no default chat yet: use --to-owner once (or pass --chat)")
        target = ["--chat-id", chat]

    sends = []                                            # (kind, value, cwd)
    if text:
        sends.append(("--markdown" if a.markdown else "--text", text, None))
    for kind, path in (("--image", a.image), ("--file", a.file)):
        if path:
            path = os.path.abspath(path)
            if not os.path.isfile(path):
                ap.error(f"no such file: {path}")
            sends.append((kind, os.path.basename(path), os.path.dirname(path)))   # lark-cli wants cwd-relative

    minute = time.strftime("%Y%m%d%H%M", time.gmtime())
    for kind, value, cwd in sends:
        key = "lpc" + hashlib.sha1("|".join([*target, kind, value, minute]).encode()).hexdigest()[:40]
        verb = "+messages-reply" if a.reply_to else "+messages-send"
        args = ["im", verb, "--as", a.ident, *target, kind, value, "--idempotency-key", key]
        if a.dry_run:
            args.append("--dry-run")
            p = common.subprocess.run(["lark-cli", *args], capture_output=True, text=True, env=common.ENV, cwd=cwd)
            print((p.stdout or p.stderr).strip())
            continue
        try:
            d = common.lark(*args, cwd=cwd)
        except common.LarkError as exc:
            print(f"SEND_FAILED {kind}: {exc}")
            sys.exit(1)
        data = d.get("data") or {}
        print(f"SENT {data.get('message_id', '?')} chat={data.get('chat_id', target[1])}")
        if a.to_owner and data.get("chat_id") and not cfg.get("default_chat"):
            cfg["default_chat"] = data["chat_id"]
            common.save_config(cfg)
            print(f"default chat saved: {data['chat_id']}")


if __name__ == "__main__":
    main()
