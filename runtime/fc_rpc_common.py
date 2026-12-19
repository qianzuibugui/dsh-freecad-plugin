#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""fc_rpc_common.py —— fc_rpc.py / fc_rpc_daemon.py 共享的 XML-RPC 调用逻辑（仅 stdlib）。

两份 helper 之前各复制了一份 _call（约 80 行），容易出现「一边修了另一边没修」的漂移；
现在统一走这里的 call(req)：返回 {ok, result} 或 {ok:false, kind, error}（不含 id）。
"""
import os
import re
import socket
import xmlrpc.client

DEFAULT_PORT = 9875
METHOD_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


def call(req):
    """执行一次 RPC 调用，返回响应 dict（不含 id，由调用方补）。"""
    method = req.get("method")
    if not isinstance(method, str) or not METHOD_RE.match(method):
        return {"ok": False, "kind": "bad-request", "error": "非法方法名: %r" % (method,)}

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
        # 旧 Python 的 ServerProxy 不认 timeout 参数：退化为无超时（Node 侧另有 kill 兜底）
        proxy = xmlrpc.client.ServerProxy(url, allow_none=True)

    try:
        result = getattr(proxy, method)(*args)
    except xmlrpc.client.Fault as f:
        return {"ok": False, "kind": "fault",
                "error": "RPC Fault %s: %s" % (f.faultCode, f.faultString)}
    except (socket.timeout, TimeoutError) as e:
        return {"ok": False, "kind": "timeout", "error": "RPC 调用超时: %s" % e}
    except ConnectionRefusedError:
        return {"ok": False, "kind": "connection",
                "error": "连不上 %s —— FreeCAD 未启动，或 FreeCADMCP addon 的 RPC 服务未运行" % url}
    except OSError as e:
        return {"ok": False, "kind": "connection", "error": "连接失败: %s" % e}
    except Exception as e:
        return {"ok": False, "kind": "internal",
                "error": "%s: %s" % (type(e).__name__, e)}

    return {"ok": True, "result": result}
