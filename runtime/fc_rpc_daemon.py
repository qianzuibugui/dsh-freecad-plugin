#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""fc_rpc_daemon.py —— dsh-freecad-plugin 持久 XML-RPC helper（只用 stdlib）。

与一次性 fc_rpc.py 同一套调用语义，但进程常驻：省掉每次工具调用 ~200-400ms
的 Python 解释器启动。**每个请求起一个线程处理**（addon 服务器是 ThreadingMixIn，
本就支持并发）：非 GUI 方法（ping/get_rpc_status/get_async_status/get_task_status/
get_parts_list）不再被长 execute_code 阻塞。协议是行分隔 JSON（每行一个请求/响应，
id 原样回显，Node 侧按 id 关联，响应可乱序）：

请求（stdin 一行）:
  {"id": 1, "method": "ping", "args": [], "timeout_ms": 8000}
  可选覆盖: {"host": "...", "port": 9875}（或环境变量 FC_RPC_HOST / FC_RPC_PORT）

响应（stdout 一行，id 原样回显，供 Node 侧并发关联）:
  {"ok": true,  "result": <RPC 返回值>, "id": 1}
  {"ok": false, "error": "...", "kind": "connection|fault|timeout|bad-request|internal", "id": 1}

生命周期：stdin EOF（宿主进程退出/管道断裂）即退出；在途请求随进程结束（daemon 线程）。
stdout 写加锁保行原子。无需 TTL。
每次调用新建 ServerProxy（对象构造无网络 I/O，开销可忽略），timeout 语义与
一次性 helper 完全一致。退出码恒为 0；成败看 JSON 的 ok 字段。
"""
import json
import os
import re
import socket
import sys
import threading
import xmlrpc.client

DEFAULT_PORT = 9875
METHOD_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_stdout_lock = threading.Lock()


def _out(obj):
    line = json.dumps(obj, ensure_ascii=False, default=str)
    with _stdout_lock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


def _call(req):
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
        # 旧 Python 的 ServerProxy 不认 timeout 参数：退化为无超时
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


def _handle(req, rid):
    """线程入口：处理一个请求并回写响应（id 关联，响应可乱序）。"""
    try:
        resp = _call(req)
    except Exception as e:  # _call 理论上全兜底，这里再保险一道
        resp = {"ok": False, "kind": "internal",
                "error": "daemon 内部错误: %s: %s" % (type(e).__name__, e)}
    resp["id"] = rid
    _out(resp)


def main():
    inflight = []
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            if not isinstance(req, dict):
                raise ValueError("request must be a JSON object")
        except Exception as e:
            _out({"ok": False, "kind": "bad-request",
                  "error": "请求 JSON 无法解析: %s" % e, "id": None})
            continue
        rid = req.get("id")
        t = threading.Thread(target=_handle, args=(req, rid), daemon=True)
        t.start()
        inflight.append(t)
        # 修剪已完成的线程，避免长活进程里列表无限增长
        inflight = [x for x in inflight if x.is_alive()]
    # stdin EOF：宿主退出。在途请求已无接收方，daemon 线程随进程结束。
    sys.exit(0)


if __name__ == "__main__":
    main()
