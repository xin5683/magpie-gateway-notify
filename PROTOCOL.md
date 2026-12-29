# 状态屏幕通信协议 — v1

`notify` 插件（`@magpie-community/gateway-notify`）打开状态屏幕（`screen.enabled` 且配置了 `screen.topic`）后，按本协议向 ntfy 主题发布事件。本文先说明能收到哪些能力（§1 能力总览），再讲传输方式、ntfy 信封、事件对象的每个字段、各 `kind` 的字段与语义，以及消费端读取规则。事件的机器可读定义见 [`protocol.schema.json`](./protocol.schema.json)（JSON Schema 2020-12）。

## 1. 能力总览（能收到什么）

这个状态屏幕能提供的能力，就是下面 8 种事件。一次模型运行（一个**回合**）从 `start` 开始，中途按实际情况穿插 `tool` / `resume` / `waiting` / `heartbeat`，最后以 `done` 或 `failed` 结束（用户在 Claude Code 里按 Esc 中断后，下一次请求到达网关时旧回合会以 `failed` 结束，并带 `interrupted: true` 与 `by`，不新增 `kind`）；Claude Code 自动为会话生成或更新标题时，还会随时插入一条 `title`（会话级事件，见 §5）：

| 能力（`kind`） | 什么时候提交 | 能拿到什么 |
|---|---|---|
| `start` 回合开始 | 用户的话到达模型时；运行中被用户的新消息重启时也会再发一条（带 `restarted: true`） | 哪个 agent（`agent` / `agentName`）、模型 `model`、项目和目录（`project` / `cwd`）、来源电脑 `via`、会话 `session`、回合 `turn`、用户提问 `query`（`showQuery` 可关） |
| `title` 会话标题 | Claude Code 自动为会话生成或更新标题时；会话级事件，可穿插在回合任意位置；标题没变不重复发 | 新标题 `sessionTitle`、更新前的标题 `previousTitle`（仅标题变化时出现） |
| `tool` 请求工具 | 模型回复里要调用工具时 | 工具名 `tools`、调用数 `count`、每次调用的 `{ name, brief }`（`brief` 是入参摘要，`showInputs` 可关） |
| `resume` 继续思考 | 工具执行完、结果回到模型时 | 刚完成的工具 `tool` / `tools` 及执行耗时 `elapsedMs` / `seconds` |
| `waiting` 等待后台代理 | 主回复结束，但 Claude Code 启动的后台代理还在运行 | 仍在运行的后台代理数量 `background` |
| `heartbeat` 仍在运行 | 回合安静超过 `heartbeatSeconds` 时周期性提交（设为 `0` 关闭） | 当前状态 `state`（`tool` / `waiting` / `thinking`）、正在跑的工具 `tool`、已运行时间 `elapsedMs` / `seconds`、提问 `query`（`showQuery` 可关） |
| `done` 完成 | 模型给出最终回答、不再请求工具 | 整个回合的耗时 `elapsedMs` / `seconds`；`includeText` 开启时还有回答摘要 `excerpt` |
| `failed` 失败 | 请求失败且 `failureHoldSeconds` 内没有重试或新消息；或者 Claude Code 里用户按 Esc 中断了回合（下一次请求带着中断标记到达时发出，带 `interrupted: true` 与 `by`） | 整个回合的耗时 `elapsedMs` / `seconds`（按失败/中断发生时刻计；中断取关闭时刻，即下一次请求到达时）；中断时还有 `interrupted: true`、`by`（`tool` 工具执行中 / `reply` 模型回复中） |

一个回合的典型序列：

```
start (seq 1) → tool (2) → resume (3) → tool (4) → resume (5) → … → done (n)
                       ↘ waiting（等后台代理）↗（主对话恢复后继续）
回合安静超过 heartbeatSeconds 时，任意位置穿插 heartbeat (2, 3, …)
会话标题生成或更新时，任意位置穿插 title（通常紧跟 start）
```

每条事件都附带同样的上下文，不需要自己拼：`turn`（回合 id）、`seq`（回合内序号）、`time`（毫秒时间）、`agent` / `agentName`、`model`、`project` / `cwd`、`via`（来源电脑）、`session`，已知会话标题时还会带上 `sessionTitle`，以及可读的 `title` / `text`。回合收到第一次模型回复后，每条事件还会附带**已用上下文**与**缓存命中率**：`contextTokens`、`cacheHitPercent` 及原始计数 `inputTokens` / `outputTokens` / `cacheReadTokens` / `cacheWriteTokens`；配置了 `screen.contextWindow`（大于 0）时再带 `contextWindow` / `contextPercent`（见 §4）。字段细节见 §4、§5。

**不提交的内容**（设计上刻意排除）：

- 子代理（subagent）内部的步骤；无工具的旁路请求（进度摘要、recap、探测等；Claude Code 的会话标题请求例外，会发成 `title` 事件）；上下文压缩（compaction）摘要；会话 recap。
- 模型回答正文：默认只发元数据；`includeText` 开启时仅在 `done` / `failed` 里带一段 `excerpt`。
- 用户提问、会话标题与工具入参：`showQuery` / `showInputs` 关闭后，相应字段不出现或为空串（`showQuery: false` 同时不采集会话标题，见 §7）。

**前提与边界**：

- 只覆盖经过该 magpie 网关的请求；多台电脑经网关转发时需开启 `allOrigins: true`，此时 `agent` 是真实客户端，`via` 列出经过的电脑。
- 多个 Claude Code 会话可以同时运行：每个会话是独立的 `turn`，各有自己的 `seq` 和心跳，事件在流里交错出现（见 §8）。
- 回合状态保存在插件内存中：插件宿主或 magpie 重启会丢失进行中的回合（该回合不会有 `done` / `failed`）。

## 2. 传输

状态屏幕就是一个 [ntfy](https://ntfy.sh) 主题：插件发布，订阅端读取。

- **发布**（插件 → ntfy）：`POST <server>/`，`Content-Type: application/json`，请求体
  `{ "topic", "title", "message", "priority", "tags" }`；配置了 `screen.token` 时带
  `Authorization: Bearer <token>`。插件不等响应、不重试，发布失败就丢掉。
- **订阅**（消费端 ← ntfy）：
  - `GET <server>/<topic>/json` — 换行分隔的 JSON（NDJSON）实时流，每行一个信封（envelope）。
  - `GET <server>/<topic>/sse` — 同样内容的 Server-Sent Events 流。
  - `GET <server>/<topic>/json?poll=1&since=all` — 一次性拉取话题当前保留的全部消息后断开；
    `since=<unix 秒>` 可从指定时间重放。
- **内容**：`screen.format: "json"`（默认）时，**信封的 `message` 字段就是事件本身**（一个 JSON 对象序列化成的字符串）。ntfy 会丢弃发布体中不属于信封的自定义字段，所以结构化事件放在 `message` 里。`screen.format: "text"` 时 `message` 是给人看的纯文本，不含结构化事件；程序消费请使用默认的 `"json"`。
- 主题内容可能包含隐私信息：`screen.showQuery` 决定是否包含你的提问，`screen.showInputs` 决定是否包含工具入参摘要。请使用自建 ntfy + `screen.token`，或一个别人猜不到的主题名。

参考订阅器：`node screen.mjs --server <server> --topic <topic> --json`，每条消息打印一行 `{ id, time, topic, title, priority, tags, event }`（见 §9）。

## 3. ntfy 信封（envelope）

`/json` 流的每一行是一个 ntfy 信封。`event` 不为 `"message"` 的行（`"open"`、`"keepalive"` 等）是流控制事件，没有事件数据，必须跳过。

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | ntfy 消息 id，每条唯一（去重键） |
| `time` | integer | ntfy 接收时间，**秒**（Unix 时间戳）。注意与事件里的 `time`（毫秒）不同 |
| `expires` | integer | 该消息从 ntfy 缓存清除的时间，秒（可有可无） |
| `event` | string | 已发布消息为 `"message"`；`"open"`、`"keepalive"` 等为流控制 |
| `topic` | string | 主题名（即 `screen.topic`） |
| `title` | string | 消息标题，与事件的 `title` 相同 |
| `message` | string | 事件本体（§4）的 JSON 字符串（`format: "json"` 时） |
| `priority` | integer 1–5 | ntfy 优先级（见 §6） |
| `tags` | string[] | ntfy 标签（emoji 名称，见 §6） |

解析一条消息：

```js
if (envelope.event !== "message") continue   // 跳过 open / keepalive / …
const event = JSON.parse(envelope.message)   // 结构化事件
```

## 4. 事件对象（公共字段）

无论 `kind` 是什么，每个事件都包含以下字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| `v` | integer | 协议版本，固定为 `1`。消费端应忽略不认识的字段；遇到不认识的 `v` 可以拒绝处理 |
| `kind` | string | 事件类型：`start`、`title`、`tool`、`resume`、`waiting`、`heartbeat`、`done`、`failed`（§5） |
| `seq` | integer ≥ 1 | 回合内事件序号：1、2、3……同一 `turn` 内严格递增 |
| `time` | integer | 事件发生时间，**毫秒**（Unix 时间戳） |
| `turn` | string | 回合 id（不透明字符串，如 `"ghux97"`）：同一回合所有事件相同；下一次运行开始会换新 id |
| `agent` | string | 用户实际对话的 agent：`"claude"`、`"codex"`、`"gemini"`、`"opencode"` 等。请求经其它 magpie 转发时取真实客户端（`caller.agent`），不会是转发者 `"magpie"`。未知时为 `""` |
| `agentName` | string | 展示名：`"Claude Code"`、`"Codex"` 等；表里没有的取首字母大写的 id；`agent` 为空时为 `"Agent"` |
| `model` | string | 请求携带的模型 id（如 `"anthropic/deepseek-v4.1-flash-1214"`）；没有时为 `""` |
| `project` | string | `cwd` 的最后一段目录名；没有时为 `""` |
| `cwd` | string | agent 的工作目录；没有时为 `""` |
| `via` | string[] | 请求经过的电脑列表，agent 所在电脑在前（如 `["xinhe-pc"]`）；agent 就跑在网关本机时为 `[]` |
| `session` | string | magpie 传递的会话 id；没有时为 `""`（此时按 agent + 目录归并回合） |
| `sessionTitle` | string | **可选**：该会话的标题（Claude Code 自动为会话生成的名字）。只在已知该会话标题时出现：`title` 事件里是新标题，之后该会话的所有事件（以及推送事件）都带最近的标题；标题同时按 `session` 缓存，跨 base（例如首个请求没有 session id、后续请求才带上）也能沿用。`showQuery: false` 时不采集，字段始终不出现 |
| `title` | string | 可读标题（与 `envelope.title` 相同；以 ` · <project>` 结尾，没有项目时不加） |
| `text` | string | 可读正文（`format: "text"` 时的 `message`）；可能为 `""` 或某些事件没有 |
| `contextTokens` | integer ≥ 0 | **可选**：回合最近一次模型回复后的上下文占用（tokens）= `inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens`。该回合还没收到任何回复时不出现 |
| `inputTokens` | integer ≥ 0 | **可选**：最近一次回复的新输入 tokens（未命中缓存的 prompt；OpenAI / Gemini 的 prompt 计数包含缓存部分，已扣除） |
| `outputTokens` | integer ≥ 0 | **可选**：最近一次回复的输出 tokens |
| `cacheReadTokens` | integer ≥ 0 | **可选**：最近一次回复命中缓存的 tokens（cache read） |
| `cacheWriteTokens` | integer ≥ 0 | **可选**：最近一次回复写入缓存的 tokens（cache write / cache creation）；OpenAI、Gemini 没有这个计数，为 0 |
| `cacheHitPercent` | number 0–100 | **可选**：当前会话的缓存命中率（%）= `cacheReadTokens / (inputTokens + cacheReadTokens + cacheWriteTokens) × 100`，保留 1 位小数 |
| `contextWindow` | integer ≥ 1 | **可选**：仅当 `screen.contextWindow` 配置为大于 0 时出现，即配置的上下文窗口大小（tokens） |
| `contextPercent` | number 0–100 | **可选**：仅当配置了 `screen.contextWindow` 时出现，= `contextTokens / contextWindow × 100`，保留 1 位小数 |

**上下文与缓存字段**来自该回合最近一次模型回复的 `usage`（Anthropic 的 `input_tokens` / `output_tokens` / `cache_read_input_tokens` / `cache_creation_input_tokens`，以及 OpenAI Chat、OpenAI Responses、Gemini 的对应字段）。它们描述的是**最近一次回复时**这次会话的上下文占用与缓存命中情况，不是历史累计：回合内每次收到回复都会刷新，之后的事件（包括 `tool`、`resume`、`heartbeat`、`done`）带最新值；`title` 事件如果在该回合中发出也带当时的值。`failed` 回合保留失败前最后一次成功回复的数字；只有数字，不受 `showQuery` / `showInputs` 隐私开关影响。窗口大小因模型而异且网关请求里不一定携带，所以 `contextPercent` 需要自己在 `screen.contextWindow` 里配置（如 `200000` 或 `1000000`）。

**回合（turn）与 `seq` 规则**：

- 一个回合 = 从用户发消息到模型给出最终回答的一次运行。
- 上一回合结束后，用户再发消息 → **新的 `turn` id，`seq` 从 1 重新开始**。
- 上一回合**仍在运行**时用户又发了新消息（打断重启）→ **`turn` id 不变，`seq` 继续递增**，插件会补发一条带 `restarted: true` 的 `start` 事件，之后所有 `elapsedMs`/`seconds` 从这条新消息起算。
- 上下文压缩（compaction）不改变 `turn` id。
- `title` 事件属于会话（`session`），不属于某个回合步骤，它不开启也不结束回合：标题回复时该会话有进行中的回合，就按该回合的 `seq` 递增发出（通常在 `start` 之后）；该回合已结束，则沿用该回合的 `turn` id，`seq` 在原值上继续递增（可能出现在 `done`/`failed` 之后）；该会话还没有任何回合时，等下一回合的 `start`（seq 1）发出后立即以 seq 2 发出。同一回合里只要出现 `title`，它照样参与该 `turn` 的 `seq` 严格递增。

## 5. 事件类型（kind）

`kind` 共 8 种。每种自己的字段只出现在该种事件里（`tools`、`tool`、`query`、`elapsedMs`、`seconds`、`sessionTitle` 会在多种事件中复用）。

### `start` — 回合开始

第一个请求到达模型时发出（你的话进入模型），或运行中的回合被你的新消息重启时发出。嵌套子代理、无工具的旁路请求（摘要、探测等；会话标题单独发 `title`）、压缩摘要、recap 都不发。

| 字段 | 类型 | 说明 |
|---|---|---|
| `query` | string | 用户最后说的自己的话（来自 `ctx.query`），空白折叠为一行，超过 400 字符截断并加 `…`。**`screen.showQuery` 为 false 时不出现** |
| `restarted` | `true` | 仅当用户新消息重启了一个仍在运行的回合时出现（同一 `turn`，`seq` 继续） |

信封：priority `2`，tags `["arrow_forward"]`。

```json
{"v":1,"kind":"start","seq":1,"time":1798338414100,"turn":"ghux97","agent":"claude","agentName":"Claude Code","model":"anthropic/deepseek-v4.1-flash-1214","project":"magpie-gateway-notify","cwd":"E:\\work\\Magpie_custom\\magpie-gateway-notify","via":["xinhe-pc"],"session":"098fd0b1-2619-4519-a73b-071edf8ace4c","query":"用 Bash 执行 echo structured-ok","title":"▶ Claude Code · magpie-gateway-notify","text":"模型: anthropic/deepseek-v4.1-flash-1214\n来源: xinhe-pc\n\n用 Bash 执行 echo structured-ok"}
```

### `title` — 会话标题

Claude Code 运行过程中会自动给会话起标题，并用一个不带工具的小请求问模型要标题。2.1.358 有两次不同措辞的命名请求，插件都识别：

- **初始标题**（`<session>` 块）：会话开场时一次，系统提示以 `You are naming a coding session` 开头，用户消息里带 `<session>…</session>`，回复是 `{"title":"…"}`（或升级时带 `<current_title>` / `<taken_title>` 的变体）。
- **kebab-case 会话名**（`<conversation>` 块）：系统提示以 `Generate a short kebab-case name (2-4 words)` 开头，用户消息是 `<conversation>…</conversation>`，回复是 `{"name":"…"}`。实测在退出计划模式（批准 `ExitPlanMode`）之后触发；得到的新名字会**替换**之前的标题（例如 `通知插件 LCD 状态` → `notify-gateway-lcd-simulator`），插件把它当作标题更新发出。

插件捕捉这些请求的回复并发出 `title` 事件：

- **首次生成**标题时发一条；之后标题被改成不同的内容时再发一条（带 `previousTitle`）。Claude Code 再次询问但得到相同标题时不重复发。
- 标题生成由 Claude Code 自己决定时机：初始标题在 TUI 会话开场时几乎必然发出（SDK / `-p` 非交互模式不会自动生成），kebab-case 改名只在特定操作后出现，短会话可能没有；`showQuery: false` 时整体关闭。
- 属于会话（`session`），不是回合步骤：不开启也不结束回合，可能穿插在回合的任意位置（通常紧跟 `start`），也可能在回合 `done` 之后才到（见 §4 的规则）。
- 发出后，该会话之后的所有事件都带 `sessionTitle` 字段；同一会话的新回合 `start` 的正文里也会列出会话标题。标题不只按 base 缓存，也按 `session` 缓存：Claude Code 的首个请求没有 session id、后续请求补上，或标题请求与回合的 base 不一致时，后续回合和推送仍会沿用标题。
- 标题回复失败、回复为空、或 `screen.showQuery` 为 `false` 时不发（标题由对话内容概括而来，随 `showQuery` 一起关闭）。

| 字段 | 类型 | 说明 |
|---|---|---|
| `sessionTitle` | string | 新标题：Claude Code 自动生成的会话标题。取回复的第一行，空白折叠为一行，去掉包裹的引号、反引号或 `**` 加粗，超过 120 字符截断并加 `…` |
| `previousTitle` | string | 仅当标题由旧标题更新而来时出现：更新前的标题 |

信封：priority `2`，tags `["label"]`；信封标题为 `🏷️ <会话标题> · <project>`。

```json
{"v":1,"kind":"title","seq":2,"time":1798338414600,"turn":"ghux97","agent":"claude","agentName":"Claude Code","model":"claude-sonnet-4-5","project":"magpie-gateway-notify","cwd":"E:\\work\\Magpie_custom\\magpie-gateway-notify","via":["xinhe-pc"],"session":"098fd0b1-2619-4519-a73b-071edf8ace4c","sessionTitle":"修复状态屏幕的并发显示","previousTitle":"状态屏幕","title":"🏷️ 修复状态屏幕的并发显示 · magpie-gateway-notify","text":"会话标题: 修复状态屏幕的并发显示\n原会话标题: 状态屏幕"}
```

### `tool` — 模型请求调用工具

回复里包含工具调用时发出（agent 即将执行这些工具）。

| 字段 | 类型 | 说明 |
|---|---|---|
| `tools` | string[] | 本次回复中出现的去重后的工具名，按首次出现顺序 |
| `count` | integer ≥ 1 | 本次回复的工具调用总数 |
| `calls` | array | 每个调用一项，按顺序：`{ "name": string, "brief": string }` |
| `calls[].name` | string | 工具名（`"Bash"`、`"Read"`、`"Grep"` 等；为空时为 `"tool"`） |
| `calls[].brief` | string | 入参的一行摘要：Bash → `command`；Read/Write/Edit/MultiEdit/NotebookEdit → `file_path`/`notebook_path`；Glob/Grep → `pattern`；WebFetch → `url`；WebSearch → `query`；Task/Agent → `description`；Skill → `skill`；SendMessage → `to`/`summary`；其它工具取第一个常见文本字段，否则取入参 JSON。空白折叠为单个空格，超过 160 字符截断并加 `…`。**`screen.showInputs` 为 false 时为 `""`**；入参为空对象 `{}` 时也为 `""` |

信封：priority `2`，tags `["wrench"]`。

```json
{"v":1,"kind":"tool","seq":2,"time":1798338415037,"turn":"ghux97","…":"…","tools":["Bash"],"count":1,"calls":[{"name":"Bash","brief":"echo structured-ok"}],"title":"🔧 Bash · magpie-gateway-notify","text":"echo structured-ok"}
```

### `resume` — 工具执行完毕，模型继续思考

携带工具结果的下一请求到达时发出。每批工具调用发一条；之后同一回合的普通重试请求不会再补发。

| 字段 | 类型 | 说明 |
|---|---|---|
| `tool` | string | 刚完成的工具名，按顺序用 `" + "` 连接（如 `"Bash + Read"`） |
| `tools` | string[] | 工具名列表，每次调用一项（重复保留） |
| `elapsedMs` | integer ≥ 0 | 从 `tool` 事件到携带工具结果的请求之间的耗时（毫秒） |
| `seconds` | integer | `Math.round(elapsedMs / 1000)` |

信封：priority `2`，tags `["thought_balloon"]`。

```json
{"v":1,"kind":"resume","seq":3,"time":1798338415796,"turn":"ghux97","…":"…","contextTokens":169676,"inputTokens":10489,"outputTokens":915,"cacheReadTokens":158272,"cacheWriteTokens":0,"cacheHitPercent":93.8,"tool":"Bash","tools":["Bash"],"elapsedMs":758,"seconds":1,"title":"💭 继续思考 · magpie-gateway-notify","text":"Bash · 1 秒"}
```

`resume`、`tool`、`heartbeat`、`done`、`title` 等事件只要该回合已收到过模型回复，就都带 `contextTokens` 及原始计数（上例是 1M 窗口模型的一次真实回复；配置 `screen.contextWindow` 后会再带 `contextWindow` 与 `contextPercent`）。

### `waiting` — 等待后台代理

模型本轮回复已结束，但 Claude Code 启动的后台代理（`Agent`、`Workflow`、`SendMessage`）仍在运行。每次暂停只发一次；后台代理回报、主对话真正结束后才发 `done`。

| 字段 | 类型 | 说明 |
|---|---|---|
| `background` | integer ≥ 1 | 仍在运行的后台代理数量 |

信封：priority `2`，tags `["hourglass_flowing_sand"]`。

```json
{"v":1,"kind":"waiting","seq":4,"time":1798338420000,"turn":"ghux97","…":"…","background":1,"title":"⏳ 等待后台代理 · magpie-gateway-notify","text":"后台代理: 1"}
```

### `heartbeat` — 仍在运行

回合长时间没有新事件时，每 `screen.heartbeatSeconds` 秒发一次（回合内每次请求都会重置计时器；设为 `0` 关闭）。失败等待期（`failureHoldSeconds`）内不发；`done`/`failed` 后停止。

| 字段 | 类型 | 说明 |
|---|---|---|
| `state` | string | `"tool"`（工具运行中）、`"waiting"`（等后台代理）、`"thinking"`（模型思考/生成中） |
| `tool` | string | 仅 `state` 为 `"tool"` 时出现：正在运行的工具名，用 `" + "` 连接 |
| `elapsedMs` | integer ≥ 0 | 从回合开始（或最近一次重启）至今的毫秒数 |
| `seconds` | integer | `Math.round(elapsedMs / 1000)` |
| `query` | string | 用户提问，超过 200 字符截断。**`showQuery` 为 false 时不出现** |

信封：priority `2`，tags `["stopwatch"]`。

```json
{"v":1,"kind":"heartbeat","seq":5,"time":1798338460000,"turn":"ghux97","…":"…","state":"tool","tool":"Bash","elapsedMs":60000,"seconds":60,"query":"用 Bash 执行 echo structured-ok","title":"⏱ 运行中 · 1 分钟 · magpie-gateway-notify","text":"工具: Bash\n模型: anthropic/deepseek-v4.1-flash-1214\n\n用 Bash 执行 echo structured-ok"}
```

### `done` / `failed` — 回合结束

`done`：模型给出最终回答，不再请求工具。`failed`：请求失败（`errors: true`），或用户在 Claude Code 里按 Esc 中断了回合（`interrupts: true`，默认开）。失败事件会先等待 `failureHoldSeconds`，若期间回合继续（重试或你发了新消息）则丢弃，因此发出的 `failed` 一定是最终结果；中断事件不等 hold，在下一次请求到达时立即关闭旧回合，标题为 `⏹ <Agent> 已中断 · <project>`。

| 字段 | 类型 | 说明 |
|---|---|---|
| `ok` | boolean | `done` 为 `true`，`failed` 为 `false`（包括中断） |
| `elapsedMs` | integer ≥ 0 | 回合开始 → 结束（失败取失败发生时刻，不含 hold 等待；中断取关闭时刻，即下一次请求到达时） |
| `seconds` | integer | `Math.round(elapsedMs / 1000)` |
| `excerpt` | string | 仅当 `includeText` 开启且最终回答有文本时出现：回答折叠为一行，超过 `maxTextLength`（默认 200）截断并加 `…` |
| `interrupted` | boolean | 仅中断事件出现，固定为 `true`：这一回合被用户 Esc 中断，不是请求失败 |
| `by` | string | 仅中断事件出现：`tool`（工具执行期间被中断）或 `reply`（模型回复期间被中断） |

信封：`done` 为 priority `3`、tags `["white_check_mark"]`；`failed` 为 priority `4`、tags `["x"]`；中断的 `failed` 为 priority `3`、tags `["warning"]`。

```json
{"v":1,"kind":"done","seq":6,"time":1798338416512,"turn":"ghux97","…":"…","ok":true,"elapsedMs":2413,"seconds":2,"title":"✅ Claude Code 完成 · magpie-gateway-notify","text":"用时 2 秒\n模型: anthropic/deepseek-v4.1-flash-1214"}
{"v":1,"kind":"failed","seq":6,"time":1798338470000,"turn":"k2ab9x","…":"…","ok":false,"elapsedMs":60000,"seconds":60,"title":"❌ Claude Code 失败 · magpie-gateway-notify","text":"用时 1 分钟\n模型: claude-opus-4-7"}
{"v":1,"kind":"failed","seq":6,"time":1798338490000,"turn":"k2ab9x","…":"…","ok":false,"interrupted":true,"by":"tool","elapsedMs":240000,"seconds":240,"title":"⏹ Claude Code 已中断 · magpie-gateway-notify","text":"用时 4 分钟\n模型: claude-opus-4-7"}
```

中断的识别方式（Claude Code，`interrupts: false` 可关）：只看到达网关的请求体，不读客户端文件。Claude Code 在按 Esc 后的下一次请求里会把 `[Request interrupted by user]`（回复中被中断）或 `[Request interrupted by user for tool use]`（工具执行中被中断）作为用户消息文本带给模型；插件在 `onRequest` 读到这个标记时，先把仍打开的旧回合按中断关闭（推送 + `failed` / `interrupted: true`），再把这次请求当作新回合开始。因为 Esc 本身不产生请求，通知会在你下一次发消息时到达；工具执行期间按 Esc 网关完全收不到信号，直到下一次请求。远程连接网关的 Claude Code（网关部署在另一台机器上）同样生效。

## 6. 优先级与标签

ntfy 优先级（1 最低 … 5 最高）与 tags：

| kind | priority | tags |
|---|---|---|
| `start` | 2 | `["arrow_forward"]` |
| `title` | 2 | `["label"]` |
| `tool` | 2 | `["wrench"]` |
| `resume` | 2 | `["thought_balloon"]` |
| `waiting` | 2 | `["hourglass_flowing_sand"]` |
| `heartbeat` | 2 | `["stopwatch"]` |
| `done` | 3 | `["white_check_mark"]` |
| `failed` | 4 | `["x"]` |
| `failed`（`interrupted: true`） | 3 | `["warning"]` |

这些只是给 ntfy 客户端的提示。程序判断状态请用 `kind`、`ok`、`state`，不要依赖 `title`、`tags` 或 `priority` 的文案。所有事件（包括 `start`/`title`/`done`/`failed`）的 `title` 都以 ` · <project>` 结尾（没有项目时不加），在 ntfy App / 网页里同时看多个会话时可据此区分项目；`title` 事件的标题是 `🏷️ <会话标题> · <project>`。

## 7. 消费端读取规则

- **排序**：同一 `turn` 内按 `seq` 排序（严格递增）。网络投递顺序不保证与 `seq` 一致。
- **去重**：按信封 `id` 去重；同一 `turn` 里已见过的 `seq` 可忽略。
- **归类**：`turn` 是一次运行；`session` 归并同一 agent 会话的多次运行；`via` + `project` 表示运行发生在哪台电脑、哪个目录。
- **会话标题**：`session` 的当前标题取该会话最新的 `title` 事件（按 `time`），或任意事件上的 `sessionTitle` 字段（已带最近标题，无需自己拼）。`title` 事件不开启也不结束回合，判断回合状态时忽略它即可；它可以出现在 `done`/`failed` 之后，不算新回合。
- **上下文与缓存**：同一 `turn` 里取 `seq` 最大（或 `time` 最新）的带 `contextTokens` 的事件，就是该回合最近一次模型回复后的上下文占用与缓存命中率；这些字段只描述当前回合的最新一次回复，不做跨回合累加。想换算成窗口占比，消费端可自己拿 `contextTokens / 窗口大小` 计算，或配置 `screen.contextWindow` 让插件直接给出 `contextPercent`。它们只有数字，不受 `showQuery` / `showInputs` 影响。
- **完整性**：一个回合可能没有 `tool`/`resume`（纯文本回答），可能没有 `waiting`，也可能直接 `start → done`；`title` 事件可能有也可能没有、位置不固定。正常结束一定有且只有一条终态事件 `done` 或 `failed`。用户在 Claude Code 里按 Esc 中断后，若后续还有请求到达网关，旧回合会先补发一条 `failed`（`interrupted: true`）再开始新回合；若中断后不再发消息，网关收不到任何信号，该回合不会发出终态事件。没有任何终态事件的回合表示被意外打断或中断后没有后续请求（插件宿主重启、magpie 重启、连接中断）。
- **隐私开关只删字段，不改变其它事件的 kind 和 seq**：`showQuery: false` → 没有 `query`，并且不采集会话标题（没有 `title` 事件，所有事件都没有 `sessionTitle`）；`showInputs: false` → 所有 `calls[].brief` 为 `""`；`includeText: false` → 没有 `excerpt`。
- **判断是否结构化**：仅当 `screen.format` 为 `"json"`（默认）时，`JSON.parse(envelope.message)` 得到的对象才有 `v` 和 `kind`。`format: "text"` 时消息只是人类可读的 `text`。
- **来源**：网关上的屏幕要处理其它 magpie 转发的请求，需开启 `allOrigins: true`；此时 `agent` 是真实客户端（`"claude"`），`via` 列出经过的电脑。
- **多会话并发**：同一话题上可以同时有多个 Claude Code 会话的回合交错出现；每个回合有独立的 `turn`、`seq` 和 `session`/`project` 字段，按 `turn` 分组即可分开，详见 §8。
- 嵌套子代理（subagent）内部的步骤永远不会发出。

## 8. 多会话并发（多个 Claude Code 同时运行）

一个 ntfy 主题可以同时承载多个 Claude Code 会话，插件保证它们互不串台：

- **回合按会话隔离**：回合键由 magpie 的 `session` 加上会话首个用户消息的哈希组成（没有 `session` 时退化为 agent + 工作目录 + 首个用户消息）。不同 Claude Code 会话的 `session` 不同 → 各自独立的回合对象、独立的 `turn` id、独立的 `seq`（各自从 1 递增）、独立的心跳定时器和开始时间。
- **每条事件自带身份**：`session`、`project`、`cwd`、`via`、`turn` 随每条事件发出；一个回合的事件永远只带它自己的这些字段。
- **标题带项目名**：所有事件标题末尾是 ` · <project>`（如 `🔧 Bash · proj-a`、`⏱ 运行中 · 1 分钟 · proj-a`），在 ntfy App / 网页里也能区分不同项目。
- **事件会交错**：多个会话同时运行时，它们的事件按发生顺序交错出现在同一主题里。消费端按 `turn` 分组、组内按 `seq` 排序即可还原每个会话的完整过程（§7）。同一会话内的子代理仍被排除。
- **终端订阅器 `screen.mjs`**：跟踪"打开中"的回合（见过 `start` 且尚未 `done`/`failed`）。同时有多个回合打开时，每行标题前加 `[project#turn]` 标签并按 `turn` 着色；只剩一个回合时标题前不加标签，输出与单会话时相同。`title` 事件不会把回合算作打开，只在旁边有别的打开回合时加 `[project#turn]` 标签：

```
[14:02:11] • ▶ Claude Code · proj-a
[14:02:12] • [proj-a#ghux97] 🏷️ 修复登录超时 · proj-a
[14:02:13] • [proj-b#k2ab9x] ▶ Claude Code · proj-b
[14:02:19] • [proj-a#ghux97] 🔧 Bash · proj-a
[14:02:20] • [proj-b#k2ab9x] 🔧 Read · proj-b
[14:02:25] • [proj-b#k2ab9x] ✅ Claude Code 完成 · proj-b
[14:02:31] • 🔧 Read · proj-a
```

超过 15 分钟没有任何事件的"打开"回合不再算打开（例如插件宿主重启丢了 `done`，残留回合不会一直给别的会话加标签）。`--json` 输出不做任何改动，`event.turn` / `event.session` 原样给出。

## 9. 消费示例

参考订阅器 `screen.mjs`（Node 18+ / Bun，零依赖）：

```sh
node screen.mjs --server http://192.168.31.36:18080 --topic magpie-claude-status --json
# 输出：{"id":"…","time":1798338415,"topic":"magpie-claude-status","title":"🔧 Bash","priority":2,"tags":["wrench"],"event":{…}}
# 加 --poll 改为一次性拉取历史后退出；加 --raw 同时输出原始 ntfy 信封
```

直接用 curl + jq：

```sh
# 实时流：只要结构化事件
curl -s http://192.168.31.36:18080/magpie-claude-status/json | jq -c 'select(.event=="message") | .message | fromjson'

# 话题历史里所有已结束的回合
curl -s "http://192.168.31.36:18080/magpie-claude-status/json?poll=1&since=all" \
  | jq -c 'select(.event=="message") | .message | fromjson | select(.kind=="done" or .kind=="failed")'

# 某个回合的工具调用及入参
curl -s "http://192.168.31.36:18080/magpie-claude-status/json?poll=1&since=all" \
  | jq -c 'select(.event=="message") | .message | fromjson | select(.turn=="ghux97" and .kind=="tool") | .calls[]'
```

最小 Node 消费示例：

```js
const res = await fetch("http://192.168.31.36:18080/magpie-claude-status/json", {
  headers: { authorization: "Bearer <screen.token>" }, // 仅在配置了 screen.token 时需要
})
const dec = new TextDecoder()
let buf = ""
for await (const chunk of res.body) {
  buf += dec.decode(chunk, { stream: true })
  let nl
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1)
    if (!line) continue
    const env = JSON.parse(line)
    if (env.event !== "message") continue
    let ev; try { ev = JSON.parse(env.message) } catch { continue }
    if (ev.v !== 1) continue
    // ev.kind, ev.turn, ev.seq, ev.agent, ev.project, …
  }
}
```

## 10. 版本

`v` 是事件对象的协议版本，当前为 `1`。在 `v: 1` 内可能新增可选字段或新的 `kind` 值：消费端必须忽略不认识的字段和 `kind`（例如 `contextTokens`、`cacheHitPercent`、`contextWindow`、`contextPercent` 等都是 `v: 1` 内新增的可选字段）。不兼容的变更会提升 `v`。信封格式属于 ntfy 自身，不受 `v` 约束。
