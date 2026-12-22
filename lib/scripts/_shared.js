/**
 * dsh-freecad-plugin —— Python 脚本生成器公共小工具（v2.11.0）。
 */

export const NL = String.fromCharCode(10);

// JSON.stringify(null) 得到字符串 "null"，Python 不认——null 参数要落到 Python 的 None。
export const pyLit = (x) => (x === null || x === undefined ? 'None' : JSON.stringify(x));
