// dsh-guard —— 工具执行前的条件反射。
//
// 四层，全部不调模型：
//   1. 模式  正则命中危险字样就拦（rules）
//   2. 频次  窗口内同一工具/同一条命令重复太多次就拦（frequency）
//   3. 状态  安静时段禁某些工具（quiet）
//   4. 白名单 写类操作的路径必须落在允许根目录内（paths）
//
// 规则表：~/.dsh/memcore/guard.json（改完 2 秒内生效，不用重载）
// 没有用户表时退回包内 rules.default.json。

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

export const name = 'dsh-guard'
export const inject = ['tools']

const HERE = path.dirname(fileURLToPath(import.meta.url))
const USER_RULES = path.join(os.homedir(), '.dsh', 'memcore', 'guard.json')
const DEFAULT_RULES = path.join(HERE, 'rules.default.json')

// 缓存 2 秒：既不让每条工具调用都读盘，也不让改规则等重启。
let cached = { at: 0, cfg: null, from: '' }

export function readConfig() {
  const now = Date.now()
  if (now - cached.at < 2000 && cached.cfg) return cached.cfg
  let cfg = { rules: [] }
  let from = ''
  for (const p of [USER_RULES, DEFAULT_RULES]) {
    try {
      const j = JSON.parse(fs.readFileSync(p, 'utf8'))
      if (Array.isArray(j.rules) && j.rules.length) {
        cfg = j
        from = p
        break
      }
    } catch {
      // 缺文件或坏 JSON：试下一个，最后为空表（等于不拦）
    }
  }
  cached = { at: now, cfg, from }
  return cfg
}

// 只取「会执行/会写」的文本字段。故意不取 content：写文件时正文里出现
// Remove-Item 字样不该被当成要删东西。
const TEXT_FIELDS = ['command', 'code', 'script', 'cmd']

export function textOf(args) {
  if (!args || typeof args !== 'object') return ''
  const parts = []
  for (const k of TEXT_FIELDS) {
    if (typeof args[k] === 'string') parts.push(args[k])
  }
  return parts.join('\n')
}

function hit(rule, why) {
  return { deny: true, rule: { id: rule.id, why: why || rule.why || rule.id }, layer: rule.layer }
}

// ── 1. 模式 ────────────────────────────────────────────────
export function checkRules(toolName, args, rules) {
  const text = textOf(args)
  for (const r of rules || []) {
    if (!r || r.enabled === false) continue
    if (r.tool) {
      if (toolName === r.tool) return hit({ ...r, layer: 'mode' })
      continue
    }
    if (!r.pattern || !text) continue
    let matched = false
    try {
      matched = new RegExp(r.pattern, 'i').test(text)
    } catch {
      continue // 坏正则当这条不存在，不阻断别的规则
    }
    if (!matched) continue
    if (r.unless) {
      try {
        if (new RegExp(r.unless, 'i').test(text)) continue
      } catch {
        // 坏 unless 当没写
      }
    }
    return hit({ ...r, layer: 'mode' })
  }
  return null
}

// ── 2. 频次 ────────────────────────────────────────────────
const seen = new Map() // key -> [timestamp, ...]

function prune(list, now, windowSec) {
  const cut = now - windowSec * 1000
  return list.filter((t) => t >= cut)
}

export function checkFrequency(toolName, args, cfg, now = Date.now()) {
  if (!cfg || !cfg.frequency || cfg.frequency.enabled === false) return null
  const windowSec = cfg.frequency.windowSec || 600

  const toolKey = `tool:${toolName}`
  const toolMarks = prune(seen.get(toolKey) || [], now, windowSec)
  toolMarks.push(now)
  seen.set(toolKey, toolMarks)
  const maxPerTool = cfg.frequency.maxPerTool || 30
  if (toolMarks.length > maxPerTool) {
    return hit({ id: 'freq-tool', layer: 'frequency' }, `${Math.round(windowSec / 60)} 分钟内 ${toolName} 调了 ${toolMarks.length} 次（上限 ${maxPerTool}）`)
  }

  const text = textOf(args)
  if (text) {
    const hash = crypto.createHash('md5').update(text).digest('hex').slice(0, 16)
    const cmdKey = `cmd:${hash}`
    const cmdMarks = prune(seen.get(cmdKey) || [], now, windowSec)
    cmdMarks.push(now)
    seen.set(cmdKey, cmdMarks)
    const maxSame = cfg.frequency.maxSameCommand || 3
    if (cmdMarks.length > maxSame) {
      return hit({ id: 'freq-cmd', layer: 'frequency' }, `同一条命令在 ${Math.round(windowSec / 60)} 分钟内重复了 ${cmdMarks.length} 次（上限 ${maxSame}），像是在空转`)
    }
  }
  return null
}

// ── 3. 状态（安静时段）─────────────────────────────────────
export function checkQuiet(toolName, cfg, now = new Date()) {
  const q = cfg && cfg.quiet
  if (!q || q.enabled === false) return null
  const from = Number(q.from)
  const to = Number(q.to)
  const hour = now.getHours()
  const inWindow = from <= to ? hour >= from && hour < to : hour >= from || hour < to
  if (!inWindow) return null
  if (!Array.isArray(q.denyTools) || !q.denyTools.includes(toolName)) return null
  return hit({ id: 'quiet-hours', layer: 'state' }, `${from}:00–${to}:00 之间不允许调 ${toolName}`)
}

// ── 4. 白名单（写路径）─────────────────────────────────────
const ABS = /[A-Za-z]:\\[^"';|&<>]*/g

function norm(p) {
  const home = process.env.USERPROFILE || process.env.HOME || ''
  return String(p)
    .replace(/^~(?=$|[\\/])/, home)
    .replace(/\//g, '\\')
    .toLowerCase()
    .replace(/\\+$/, '')
}

export function checkPaths(toolName, args, cfg) {
  const c = cfg && cfg.paths
  if (!c || c.enabled === false) return null
  const roots = (c.allowedRoots || []).map(norm)
  if (!roots.length) return null
  const inside = (p) => {
    const lp = norm(p)
    return roots.some((r) => lp === r || lp.startsWith(r + '\\'))
  }

  if (Array.isArray(c.writeTools) && c.writeTools.includes(toolName)) {
    const target = args && (args.file_path || args.path)
    if (typeof target === 'string' && path.isAbsolute(target) && !inside(target)) {
      return hit({ id: 'path-write', layer: 'path' }, `要写的 ${target} 不在允许的根目录里`)
    }
  }

  const text = textOf(args)
  const cmds = Array.isArray(c.writeCommands) ? c.writeCommands : []
  if (text && cmds.some((w) => text.includes(w))) {
    const abs = [...text.matchAll(ABS)].map((m) => m[0])
    const bad = abs.find((p) => !inside(p))
    if (bad) return hit({ id: 'path-cmd', layer: 'path' }, `写命令的目标 ${bad} 不在允许的根目录里`)
  }
  return null
}

// ── 汇总 ───────────────────────────────────────────────────
export function decide(toolName, args, cfg, now) {
  const conf = cfg || readConfig()
  const at = now === undefined ? Date.now() : now
  return (
    checkRules(toolName, args, conf.rules) ||
    checkQuiet(toolName, conf, new Date(at)) ||
    checkPaths(toolName, args, conf) ||
    checkFrequency(toolName, args, conf, at)
  )
}

export function apply(ctx) {
  ctx.on('tools/pre-execute', async (exec, next) => {
    const result = decide(exec?.name, exec?.arguments)
    if (!result) return next()
    const r = result.rule
    return {
      kind: 'deny',
      reason: `guard 拦下：${r.why}（规则 ${r.id}）。确实要做，改 ~/.dsh/memcore/guard.json 再试。`,
      info: { name: 'GuardDeniedError', code: 'GUARD_DENIED', rule: r.id, layer: result.layer },
    }
  }, { prepend: true })
}
