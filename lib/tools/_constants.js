/**
 * dsh-freecad-plugin —— 共享常量：VERSION / 超时预算 T / 内部 RPC 超时（v2.11.0 拆单体时抽出）。
 * VERSION 读 package.json，保持单一真源；tool-specs.js 仍 re-export VERSION / T（向后兼容）。
 */
import { readFileSync } from 'node:fs';

// 版本单一真源：读 package.json（避免 index.js / package.json 双写漂移；host 测试再兜一道）。
export const VERSION = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
export const NL = String.fromCharCode(10);
// 宿主调用预算 vs 内部 RPC 超时：addon 允许 execute_code 最长 1800s；RPC 预算 = addon 超时 + 15s 余量。
export const HOST_MAX = 1830000;
export const DO_RPC_TIMEOUT = 180000;
export const EXPORT_RPC_TIMEOUT = 180000;
export const FEM_RPC_TIMEOUT = 615000;
export const SEE_RPC_TIMEOUT = 60000;
export const RELOAD_RPC_TIMEOUT = 60000;
// fc_measure 的 GUI 线程超时：默认 300s（45 对齿轮干涉实测 121s）；显式 timeout 上限 1800s（addon 上限）。
export const MEASURE_DEFAULT_TIMEOUT_S = 300;
export const T = {
    // v2.11.0：8s ping + 12s status + 8s parts + 5s FEM 探测 + daemon 兜底闸 8s = 41s；给到 60s 留足余量。
    health: 60000,
    scene: 90000,
    see: 150000,
    do: HOST_MAX,
    audit: 90000,
    export: HOST_MAX,
    measure: HOST_MAX,
    assembly: HOST_MAX,
    // v2.7.0：fc_sketch / fc_spreadsheet / fc_partdesign 的可选 timeout（默认 300s / 上限 1800s）。
    model: HOST_MAX,
    // v2.9.0：fc_headless 的宿主预算——无头进程 timeout 上限 1800s，留 30s 余量（= HOST_MAX）。
    headless: HOST_MAX,
    // v2.10.0：fc_techdraw_export / fc_techdraw_dimension 的宿主预算——可选 timeout 上限 1800s（= HOST_MAX）。
    techdraw: HOST_MAX,
    // v2.12.0：fc_deliver 顺序跑 audit(90s) + mesh(90s) + 最多两件导出（每件 timeout 上限 750s）——留足余量。
    deliver: HOST_MAX,
    // v2.13.0：fc_deliver_verify 只读 manifest + 哈希校验（Node 侧，无 RPC）。
    deliverVerify: 30000,
    // v2.11.0 P2：原名 launch 易与 fc_launch（T.fcLaunch）混淆——它其实是 fc_rt_do_async 的预算。
    asyncLaunch: 30000,
    job: 30000,
    obj: 60000,
    sel: 30000,
    task: 15000,
    snapshot: 60000,
    restore: 60000,
    fem: HOST_MAX,
    parts: 15000,
    insert: 60000,
    reload: 100000,
    comment: 30000,
    // fc_launch：诊断只读很快；launch=true 时 wait 默认 60s / 上限 150s，留足余量。
    fcLaunch: 180000,
};
