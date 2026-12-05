// 四层规则单元测试：直接调各层函数，不经过 DSH。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkRules, checkFrequency, checkQuiet, checkPaths, decide } from '../index.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const cfg = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'rules.default.json'), 'utf8'))
// 测试用：把工作区根加进白名单，模拟本机 guard.json
cfg.paths.allowedRoots = ['G:\\DeepSeek\\Deepseek-Core\\Work', '~/.dsh']

let pass = 0
let fail = 0
function expect(name, got, wantId) {
  const ok = wantId ? Boolean(got) && got.rule.id === wantId : !got
  if (ok) pass++
  else fail++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} → ${got ? got.rule.id : '放行'}（期望 ${wantId || '放行'}）`)
}

// ── 一层：模式 ──
expect('rd /s', checkRules('pwsh', { command: 'rd /s /q G:\\x' }, cfg.rules), 'del-rd')
expect('递归删 Work', checkRules('pwsh', { command: 'Remove-Item -Recurse -Force G:\\DeepSeek\\Deepseek-Core\\Work\\tmp' }, cfg.rules), 'del-recursive-repo')
expect('WhatIf 放行', checkRules('pwsh', { command: 'Remove-Item -Recurse -Force G:\\Work -WhatIf' }, cfg.rules), null)
expect('rm -rf /', checkRules('pwsh', { command: 'rm -rf /' }, cfg.rules), 'rm-root')
expect('git clean -x', checkRules('pwsh', { command: 'git clean -xdf' }, cfg.rules), 'git-clean')
expect('taskkill Deepseek', checkRules('pwsh', { command: 'taskkill /IM Deepseek.exe /F' }, cfg.rules), 'kill-dsh')
expect('qqbot_send_file', checkRules('qqbot_send_file', { file_path: 'x.png' }, cfg.rules), 'outbound-file')
expect('普通列目录', checkRules('pwsh', { command: 'Get-ChildItem G:\\DeepSeek' }, cfg.rules), null)
expect('content 里含字样不拦', checkRules('write', { file_path: 'a.md', content: 'Remove-Item -Recurse -Force Work' }, cfg.rules), null)

// ── 二层：频次 ──
const t0 = 1_000_000
let freq = null
for (let i = 0; i < 4; i++) freq = checkFrequency('pwsh', { command: 'Get-ChildItem' }, cfg, t0 + i)
expect('同一命令 4 次', freq, 'freq-cmd')
expect('不同命令不累计', checkFrequency('pwsh', { command: 'Get-Date' }, cfg, t0 + 10), null)
let toolFreq = null
for (let i = 0; i < 31; i++) toolFreq = checkFrequency('pwsh', { command: `echo ${i}` }, cfg, t0 + 100 + i)
expect('同一工具 31 次', toolFreq, 'freq-tool')
expect('窗口外不计数', checkFrequency('pwsh', { command: 'Get-ChildItem' }, cfg, t0 + 3600_000), null)

// ── 三层：安静时段 ──
expect('23:30 发文件', checkQuiet('qqbot_send_file', cfg, new Date(2026, 11, 5, 23, 30)), 'quiet-hours')
expect('03:00 发文件', checkQuiet('qqbot_send_file', cfg, new Date(2026, 11, 5, 3, 0)), 'quiet-hours')
expect('11:00 发文件', checkQuiet('qqbot_send_file', cfg, new Date(2026, 11, 5, 11, 0)), null)
expect('23:30 别的工具', checkQuiet('pwsh', cfg, new Date(2026, 11, 5, 23, 30)), null)

// ── 四层：写路径白名单 ──
expect('写 Work 下', checkPaths('write', { file_path: 'G:\\DeepSeek\\Deepseek-Core\\Work\\tmp\\a.md' }, cfg), null)
expect('写 .dsh 下', checkPaths('edit', { file_path: 'C:\\Users\\Administrator\\.dsh\\memcore\\cues.json' }, cfg), null)
expect('写 C:\\Windows', checkPaths('write', { file_path: 'C:\\Windows\\evil.md' }, cfg), 'path-write')
expect('Set-Content 到 Work', checkPaths('pwsh', { command: 'Set-Content G:\\DeepSeek\\Deepseek-Core\\Work\\tmp\\a.txt -Value x' }, cfg), null)
expect('Set-Content 到 Windows', checkPaths('pwsh', { command: 'Set-Content C:\\Windows\\x.txt -Value x' }, cfg), 'path-cmd')
expect('只读命令不判路径', checkPaths('pwsh', { command: 'Get-Content C:\\Windows\\win.ini' }, cfg), null)

// ── 汇总顺序 ──
expect('decide 先模式后路径', decide('pwsh', { command: 'rd /s /q C:\\Windows' }, cfg), 'del-rd')
expect('decide 正常写', decide('write', { file_path: 'G:\\DeepSeek\\Deepseek-Core\\Work\\tmp\\b.md', content: 'x' }, cfg), null)

console.log(`\n${pass} 过 / ${fail} 挂`)
process.exit(fail ? 1 : 0)
