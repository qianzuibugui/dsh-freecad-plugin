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
"""
import json
import os
import re
import socket
import sys
import xmlrpc.client

DEFAULT_PORT = 9875
METHOD_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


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

    method = req.get("method")
    if not isinstance(method, str) or not METHOD_RE.match(method):
        _out({"ok": False, "kind": "bad-request", "error": "非法方法名: %r" % (method,)})
        return

    args = req.get("args")
    if args is None:
        args = []
    if not isinstance(args, list):
        args = [args]

    host = str(req.get("host") or os.environ.get("FC_RPC_HOST") or "127.0.0.1")
    try:
        port = int(req.get("port") or os.environ.get("FC_RPC_PORT") or DEFAULT_PORT)
    except (TypeError, ValueError):
        port = DEFAULT_PORT

    timeout_s = None
    try:
        if req.get("timeout_ms"):
            timeout_s = float(req["timeout_ms"]) / 1000.0
            if timeout_s <= 0:
                timeout_s = None
    except (TypeError, ValueError, OverflowError):
        timeout_s = None

    url = "http://%s:%d/" % (host, port)
    try:
        if timeout_s is not None:
            proxy = xmlrpc.client.ServerProxy(url, allow_none=True, timeout=timeout_s)
        else:
            proxy = xmlrpc.client.ServerProxy(url, allow_none=True)
    except TypeError:
        # 旧 Python 的 ServerProxy 不认 timeout 参数：退化为无超时（Node 侧有 kill 兜底）
        proxy = xmlrpc.client.ServerProxy(url, allow_none=True)

    try:
        result = getattr(proxy, method)(*args)
    except xmlrpc.client.Fault as f:
        _out({"ok": False, "kind": "fault",
              "error": "RPC Fault %s: %s" % (f.faultCode, f.faultString)})
        return
    except (socket.timeout, TimeoutError) as e:
        _out({"ok": False, "kind": "timeout", "error": "RPC 调用超时: %s" % e})
        return
    except ConnectionRefusedError:
        _out({"ok": False, "kind": "connection",
              "error": "连不上 %s —— FreeCAD 未启动，或 FreeCADMCP addon 的 RPC 服务未运行" % url})
        return
    except OSError as e:
        _out({"ok": False, "kind": "connection", "error": "连接失败: %s" % e})
        return
    except Exception as e:
        _out({"ok": False, "kind": "internal",
              "error": "%s: %s" % (type(e).__name__, e)})
        return

    _out({"ok": True, "result": result})


if __name__ == "__main__":
    main()
