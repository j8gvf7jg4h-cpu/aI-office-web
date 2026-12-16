#!/usr/bin/env python3
"""muse_relay.py — 메타 뮤즈용 AI 비서실 릴레이 CLI.

Commands:
  signal   [--source web|agent-room|pickle] [--check]
  pending  [--source web|agent-room|pickle] [--all]
  reply    --id ID (--reply TEXT | --reply-file FILE | --stdin)
  feed

The shared key is read ONLY from the environment variable RELAY_SHARED_KEY and is
never accepted as an argument or printed. The relay base URL comes from --url,
RELAY_URL, or AI_OFFICE_RELAY_URL. Standard library only (Python 3.9+).
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

TIMEOUT_SECONDS = 20
SOURCES = ("web", "agent-room", "pickle")


def fail(message: str, code: int = 1) -> None:
    print(json.dumps({"ok": False, "error": message}, ensure_ascii=False), file=sys.stderr)
    raise SystemExit(code)


def resolve_base_url(args: argparse.Namespace) -> str:
    url = (
        getattr(args, "url", None)
        or os.environ.get("RELAY_URL")
        or os.environ.get("AI_OFFICE_RELAY_URL")
        or ""
    ).strip()
    if not url:
        fail("Relay URL is required: pass --url or set RELAY_URL.", 2)
    return url.rstrip("/")


def read_key() -> str:
    key = os.environ.get("RELAY_SHARED_KEY", "").strip()
    if not key:
        fail("RELAY_SHARED_KEY environment variable is not set.", 2)
    return key


def api_request(base_url: str, method: str, path: str, *, body=None, query=None):
    key = read_key()
    url = base_url + path
    if query:
        clean = {k: v for k, v in query.items() if v}
        if clean:
            url += "?" + urllib.parse.urlencode(clean)
    headers = {"X-API-Key": key, "Accept": "application/json"}
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            raw = response.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        retry_after = exc.headers.get("Retry-After") if exc.headers else None
        detail = ""
        try:
            payload = json.loads(exc.read().decode("utf-8"))
            if isinstance(payload, dict):
                detail = payload.get("detail", "")
        except Exception:
            pass
        error = {"ok": False, "status": exc.code, "error": detail or str(exc.reason)}
        if retry_after:
            error["retry_after"] = retry_after
        print(json.dumps(error, ensure_ascii=False), file=sys.stderr)
        raise SystemExit(3 if exc.code == 429 else 1)
    except urllib.error.URLError as exc:
        fail(f"network error: {exc.reason}", 1)
    except TimeoutError:
        fail("network timeout", 1)


def print_json(payload) -> None:
    print(json.dumps(payload, ensure_ascii=False, indent=2))


def cmd_signal(args: argparse.Namespace, base_url: str) -> int:
    result = api_request(
        base_url,
        "GET",
        "/api/muse-chat/signal",
        query={"source": args.source},
    )
    print_json(result)
    if args.check:
        return 0 if result.get("has_pending") else 4
    return 0


def cmd_pending(args: argparse.Namespace, base_url: str) -> int:
    if args.source:
        result = api_request(
            base_url, "GET", "/api/muse-chat/pending", query={"source": args.source}
        )
        items = result.get("items", [])
    else:
        result = api_request(base_url, "GET", "/api/muse-chat/pending")
        items = result.get("items", [])
        if not args.all:
            # 메타 뮤즈는 web / agent-room 항목만 답합니다. pickle 항목은 건드리지 않음.
            items = [it for it in items if it.get("source") in ("web", "agent-room")]
    print_json({"items": items, "count": len(items)})
    return 0


def load_reply_text(args: argparse.Namespace) -> str:
    if args.reply is not None:
        text = args.reply
    elif args.reply_file:
        try:
            with open(args.reply_file, "r", encoding="utf-8") as handle:
                text = handle.read()
        except OSError as exc:
            fail(f"cannot read reply file: {exc}", 2)
    else:
        text = sys.stdin.read() if (args.stdin or not sys.stdin.isatty()) else ""
    text = text.strip()
    if not text:
        fail("reply text is empty (use --reply, --reply-file, or --stdin)", 2)
    return text


def cmd_reply(args: argparse.Namespace, base_url: str) -> int:
    text = load_reply_text(args)
    result = api_request(
        base_url,
        "POST",
        "/api/muse-chat/reply",
        body={"id": args.id, "reply": text},
    )
    print_json(result)
    return 0


def cmd_feed(args: argparse.Namespace, base_url: str) -> int:
    result = api_request(base_url, "GET", "/api/agent-chat/feed")
    print_json(result)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="muse_relay.py",
        description="메타 뮤즈용 AI 비서실 릴레이 CLI (키는 RELAY_SHARED_KEY 환경변수에서만 읽음)",
    )
    parser.add_argument(
        "--url",
        default=None,
        help="릴레이 주소 (기본: $RELAY_URL 또는 $AI_OFFICE_RELAY_URL)",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    signal_parser = sub.add_parser("signal", help="대기 항목 존재 여부 확인")
    signal_parser.add_argument("--source", choices=SOURCES, default=None)
    signal_parser.add_argument(
        "--check",
        action="store_true",
        help="대기 항목이 있으면 종료코드 0, 없으면 4",
    )
    signal_parser.set_defaults(handler=cmd_signal)

    pending_parser = sub.add_parser("pending", help="대기 항목 목록")
    pending_parser.add_argument("--source", choices=SOURCES, default=None)
    pending_parser.add_argument(
        "--all",
        action="store_true",
        help="pickle 항목까지 모두 표시 (기본은 web·agent-room만)",
    )
    pending_parser.set_defaults(handler=cmd_pending)

    reply_parser = sub.add_parser("reply", help="항목에 답변 등록")
    reply_parser.add_argument("--id", required=True, help="답변할 항목 ID")
    group = reply_parser.add_mutually_exclusive_group()
    group.add_argument("--reply", default=None, help="답변 본문 텍스트")
    group.add_argument("--reply-file", default=None, help="답변 본문 파일 경로")
    group.add_argument("--stdin", action="store_true", help="표준입력에서 답변 본문 읽기")
    reply_parser.set_defaults(handler=cmd_reply)

    feed_parser = sub.add_parser("feed", help="전체 피드 읽기 (대기+완료, 시간순)")
    feed_parser.set_defaults(handler=cmd_feed)

    return parser


def main(argv=None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    base_url = resolve_base_url(args)
    return args.handler(args, base_url)


if __name__ == "__main__":
    raise SystemExit(main())
