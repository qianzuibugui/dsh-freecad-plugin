#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""fc_rpc.py —— dsh-freecad-plugin 随包 XML-RPC helper（只用 stdlib）。

DSH host（Node 侧）没有内置 XML-RPC，所以每次工具调用都经过本 helper：
Node spawn `python fc_rpc.py`，stdin 传入一行 JSON 请求，stdout 回一行 JSON 响应。

请求（stdin JSON）:
  {"method": "ping", "args": [], "timeout_ms": 8000}
  可选覆盖: {"host": "...", "port": 9875}（或环境变量 FC_RPC_HOST / FC_RPC_PORT）

响应（stdout 单行 JSON）:
  {"ok": true,  "result": <RPC 返回值>}
  {"ok": false, "error": "...", "kind": "connection|fault|timeout|bad-request|internal"}

退出码恒为 0（除非 Python 自身崩溃）；成败看 JSON 的 ok 字段。
Node 侧另有 kill 兜底，本文件的 timeout 是第二道闸。
调用逻辑与 fc_rpc_daemon.py 共用 fc_rpc_common.call（避免两份 _call 漂移）。
"""
import json
import sys

from fc_rpc_common import call


def _out(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False, default=str) + "\n")
    sys.stdout.flush()


def main():
    raw = sys.stdin.read()
    try:
        req = json.loads(raw) if raw.strip() else {}
        if not isinstance(req, dict):
            raise ValueError("request must be a JSON object")
    except Exception as e:
        _out({"ok": False, "kind": "bad-request", "error": "请求 JSON 无法解析: %s" % e})
        return

    _out(call(req))


if __name__ == "__main__":
    main()
