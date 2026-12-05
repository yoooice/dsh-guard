# dsh-guard

给 DSH 的工具调用加一道条件反射：工具执行前先用字符串判一遍，命中就拦，不调模型、不花 token。

## 为什么

agent 能做很多事，默认没人拦。删目录、杀进程、半夜往 QQ 发文件、把文件写到系统盘——这些动作不需要理解就能判出来，却常常等出事了才被看见。

模型审查（每调用一次多跑一轮模型）能判得更细，但那不是反射：反射应该不过脑、零延迟、失败时行为确定。

## 四层

| 层 | 判什么 | 示例规则 |
|---|---|---|
| `mode` 模式 | 命令里出现危险写法 | `rm -rf /`、`git clean -x`、`taskkill ... Deepseek` |
| `frequency` 频次 | 10 分钟内同一工具 >30 次，或同一条命令重复 >3 次 | 防循环、防刷 |
| `quiet` 安静时段 | 23:00–07:00 禁对外工具 | 夜里不该发消息 |
| `path` 白名单 | `write`/`edit` 的目标、写命令里的绝对路径，必须在允许的根下 | 防写到系统盘 |

`decide()` 的顺序：模式 → 安静 → 白名单 → 频次，第一条命中就拒。

## 安装

```bash
# 1. 把本目录放进 profile 的 node_modules
#    C:\Users\<you>\.dsh\profiles\desktop\node_modules\dsh-guard
# 2. profile 的 package.json 里加依赖并挂进 bundles
#    "dependencies": { "dsh-guard": "link:G:/path/to/dsh-guard" }
#    "dsh": { "profile": { "bundles": ["...", "dsh-guard"] } }
# 3. 重启 DSH
```

插件走 `tools/pre-execute` 钩子（`{ prepend: true }`），拒绝时返回：

```js
{ kind: 'deny', reason, info: { name: 'GuardDeniedError', code: 'GUARD_DENIED', rule, layer } }
```

## 配置

生效配置在 `~/.dsh/memcore/guard.json`，不存在时回退本目录的 `rules.default.json`。**改完 2 秒内生效，不用重启、不用重载。**

```json
{
  "rules": [
    {
      "id": "del-rd",
      "layer": "mode",
      "tools": ["pwsh"],
      "fields": ["command", "cmd", "script", "code"],
      "pattern": "(?:^|[;&|]\\s*)(?:rd\\s+/s|del\\s+/[sfq])",
      "unless": "-WhatIf",
      "reason": "命令行递归删除，不可恢复"
    }
  ],
  "frequency": { "enabled": true, "windowSec": 600, "maxSameCommand": 3, "maxPerTool": 30 },
  "quiet":     { "enabled": true, "from": 23, "to": 7, "denyTools": ["qqbot_send_file"] },
  "paths": {
    "enabled": true,
    "writeTools": ["write", "edit"],
    "writeCommands": ["Set-Content ", "Out-File ", "Copy-Item "],
    "allowedRoots": ["~/.dsh"]
  }
}
```

字段：

- `tools`：工具名，省略则对所有工具生效；`fields`：只在这些参数里找文本（默认 `command/cmd/script/code`，**不扫 `content`**，写文件正文里出现 `Remove-Item` 不该被当成要删东西）。
- `pattern`：正则源码（字符串）；`unless`：出现该子串就放行（`-WhatIf` 演练）。
- `allowedRoots`：支持 `~` 展开；不在根下的写操作会被拦。

## 加一条规则

改 `~/.dsh/memcore/guard.json` 的 `rules`，加 `id`/`layer`/`tools`/`fields`/`pattern`/`reason`。规则表是数据，不碰代码。

## 测试

```bash
node test/test_guard.mjs
```

25 个用例：模式 9、频次 4、安静 4、白名单 6、汇总 2，含反例（`-WhatIf` 放行、`content` 里含字样不拦、只读命令不判路径）。

## 限界

- 只认字面，换写法就漏（`rd /s` 被拦，等价的其他写法未必）。
- 看不见对话，也看不见我自己敲的字。
- 频次状态在内存里，重启清零。
- 路径白名单在 Windows 上按 `\` 归一化；跨盘符的 junction 要两条都写进 `allowedRoots`。
- 这是补丁层，不是沙箱：真正该改的是审批策略。

与 DeepSeek 官方无关。
