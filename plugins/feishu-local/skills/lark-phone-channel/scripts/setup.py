#!/usr/bin/env python3
"""Find (or re-find with --refresh) the owner, the bot and the bot's p2p chat with the owner from the local lark-cli
login, save them to ~/.config/lark-phone-channel/config.json and print them. Read-only on Feishu: it sends nothing.

  python3 -I setup.py            # show the cached config, discovering it on first use
  python3 -I setup.py --refresh  # discover again (another login, another bot)
  python3 -I setup.py --tz Asia/Shanghai   # the owner's time zone for the times the scripts print
"""

from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--refresh", action="store_true")
    ap.add_argument("--tz", help="IANA time zone name, e.g. Asia/Shanghai")
    a = ap.parse_args()
    try:
        cfg = common.load_config(refresh=a.refresh)
    except common.LarkError as exc:
        print(f"SETUP_FAILED: {exc}")
        sys.exit(1)
    if a.tz:
        try:
            from zoneinfo import ZoneInfo
            ZoneInfo(a.tz)
        except Exception:  # noqa: BLE001
            ap.error(f"unknown time zone: {a.tz}")
        cfg["tz"] = a.tz
        common.save_config(cfg)
    print(json.dumps(cfg, ensure_ascii=False, indent=1))
    print(f"config: {common.CONFIG}")
    if not cfg.get("default_chat"):
        print("No p2p chat between the bot and the owner yet: `send.py --to-owner --text ...` opens one and saves it.")


if __name__ == "__main__":
    main()
