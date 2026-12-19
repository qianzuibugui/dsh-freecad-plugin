#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""fc_rpc_daemon.py —— dsh-freecad-plugin 持久 XML-RPC helper（只用 stdlib）。

与一次性 fc_rpc.py 同一套调用语义（共用 fc_rpc_common.call），但进程常驻：省掉每次
工具调用 ~200-400ms 的 Python 解释器启动。**每个请求起一个线程处理**（addon 服务器是
ThreadingMixIn，本就支持并发）：非 GUI 方法（ping/get_rpc_status/get_async_status/
get_task_status/get_parts_list）不再被长 execute_code 阻塞。协议是行分隔 JSON（每行一个
请求/响应，id 原样回显，Node 侧按 id 关联，响应可乱序）：

请求（stdin 一行）:
  {"id": 1, "method": "ping", "args": [], "timeout_ms": 8000}
  可选覆盖: {"host": "...", "port": 9875}（或环境变量 FC_RPC_HOST / FC_RPC_PORT）

响应（stdout 一行，id 原样回显，供 Node 侧并发关联）:
  {"ok": true,  "result": <RPC 返回值>, "id": 1}
  {"ok": false, "error": "...", "kind": "connection|fault|timeout|bad-request|internal", "id": 1}

生命周期：stdin EOF（宿主进程退出/管道断裂）即退出；在途请求随进程结束（daemon 线程）。
stdout 写加锁保行原子。无需 TTL。
并发上限：MAX_WORKERS 个在途线程；满载时读取 stdin 阻塞（背压），不会无限起线程。
每次调用新建 ServerProxy（对象构造无网络 I/O，开销可忽略），timeout 语义与一次性 helper 完全一致。
退出码恒为 0；成败看 JSON 的 ok 字段。
"""
import json
import sys
import threading

from fc_rpc_common import call

MAX_WORKERS = 16
_stdout_lock = threading.Lock()


def _out(obj):
    line = json.dumps(obj, ensure_ascii=False, default=str)
    with _stdout_lock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


def _handle(req, rid):
    """线程入口：处理一个请求并回写响应（id 关联，响应可乱序）。"""
    try:
        resp = call(req)
    except Exception as e:  # call 理论上全兜底，这里再保险一道
        resp = {"ok": False, "kind": "internal",
                "error": "daemon 内部错误: %s: %s" % (type(e).__name__, e)}
    resp["id"] = rid
    _out(resp)


def _run_slot(slots, req, rid):
    try:
        _handle(req, rid)
    finally:
        slots.release()


def main():
    slots = threading.BoundedSemaphore(MAX_WORKERS)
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
        slots.acquire()
        try:
            t = threading.Thread(target=_run_slot, args=(slots, req, rid), daemon=True)
            t.start()
        except Exception:
            slots.release()
            raise
    # stdin EOF：宿主退出。在途请求已无接收方，daemon 线程随进程结束。
    sys.exit(0)


if __name__ == "__main__":
    main()
