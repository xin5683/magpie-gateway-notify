# @magpie-community/gateway-notify

A push to your phone or team chat when an agent's turn is done — Claude Code, Codex, Gemini CLI or any agent behind [magpie](https://usemagpie.ai) — so a long task can run while you're away from the screen.

```sh
magpie plugin add @magpie-community/gateway-notify
TOPIC="magpie-$(openssl rand -hex 12)"; echo "$TOPIC"
magpie plugin options notify "{\"channels\":[{\"type\":\"ntfy\",\"topic\":\"$TOPIC\"}]}"
```

The topic is the only thing keeping your pushes private on ntfy.sh — anyone who knows it can read them — so use a random one like this, never a word or a name. The options the plugin ships with leave the topic empty, and nothing is sent until you fill it in.

Then subscribe to the same topic in the ntfy app (iOS, Android, or the web), and you'll hear about every turn that ran 3 minutes or more:

```
✅ Claude Code done · my-project
took 12 min
Model: anthropic/claude-opus-4-7
```

## When it sends

A *turn* starts when your own words reach the model, and ends when the model answers without asking for another tool. magpie sees both, whatever the agent: the hook marks the start in `onRequest` and reads the finished reply in `onResponse`.

- It sends when a turn ends and ran at least `minMinutes`.
- A request that fails (`errors`, on by default) ends the turn too, with ❌ instead of ✅.
- Requests that offer the model no tools — the titles, summaries and probes agents make on the side — are left out: they neither start nor end a turn.
- A new message from you while a turn runs starts it over.
- Subagents are left out. Subagents share their parent's session, so a conversation is the session plus its first user message (for Codex, its thread id, or else its first user message that isn't one of Codex's own `<environment_context>`-style blocks). Codex marks the subagents it starts (`client_metadata`: `x-openai-subagent`, `parent_thread_id`), so those are always nested, except `/review`, which you start and wait for. For Claude Code, a conversation that first shows up while another conversation in the same session is mid-request or running a tool is a subagent, and its end sends nothing and doesn't touch the main turn. A conversation unseen for 15 minutes no longer counts, and agents magpie gives no session id are never treated as nested.
- Compaction doesn't end a turn. Claude Code's summary request (its instructions follow a "CRITICAL: Respond with TEXT ONLY" preamble, often in the same message as the last tool result) and Codex's compaction neither open nor close one. The conversation that goes on from the summary is matched to the conversation that asked for it, and keeps its turn and start time; a subagent that compacts stays a subagent. Codex's local compaction offers no tools, so it's otherwise left out like any side call; the summary it then sends as a user message, and its `<subagent_notification>`, aren't your words and don't start a turn.
- A subagent's progress label doesn't end anything. Claude Code 2.1.318 and newer asks the model about every 30 seconds for a 3-5 word label of what each running subagent is doing: the subagent's own conversation, tools and all, with "Describe your most recent action in 3-5 words…" as the newest user text, answered with plain text. That request is left out like a side call, so it neither ends the subagent's turn nor makes the subagent's next request look like a conversation of its own once the parent has been quiet a while (which pushed "done" from the middle of a long agent's work). From 2.1.330, when the small fast model may write the label (a first-party API key) or on Bedrock, Vertex, Foundry or a gateway, Claude Code sends short notes about the subagent instead: one user message, its own system prompt, no tools. A request with no tools never opens or ends a turn, so that one needs nothing more. `CLAUDE_CODE_DISABLE_AGENT_PROGRESS_SUMMARIES=1` turns the requests off in Claude Code itself.
- A session recap doesn't end anything. When you've been away a while (5+ minutes) or run `/recap`, Claude Code forks the conversation — tools and all — with "The user stepped away and is coming back. Recap in under 40 words…" as the newest user message and shows the one-line answer above the input. That request carries none of your words, so it neither opens nor closes a turn: a recap that is aborted, retried or answered sends no push and can't end a turn that is still open.
- Claude Code's background agents belong to the turn that launched them. When the Agent tool answers "Async agent launched successfully", the main conversation may stop and say it's waiting: that sends nothing. When the agent finishes, Claude Code resumes the main conversation with a notification (`[SYSTEM NOTIFICATION - NOT USER INPUT]`); that isn't your words (even with other `<system-reminder>` blocks beside it), so it doesn't start a new turn, and the push comes when the main conversation ends with no agent still out, timed from your message. Agents are tracked by their tool-use id and agent id, so a retried request or an agent that notifies twice is counted once. A notification that names a tool-use id ends that call only; one that names only the agent ends every call it is out under. A notification whose `<note>` says the agent will notify again — it stopped with background work of its own still running ("the result below may be interim"), or messages sent to it came too late and it is being resumed with them — doesn't count as its end: the turn waits for the next one, which may carry only the agent's id. Only the `<note>` is read for this, never the agent's own `<result>`, which may quote the same words. `SendMessage` to an agent that has finished resumes it in the background (its result has `resumedAgentId`), and holds the turn the same way until the agent notifies again, under the `SendMessage` call's id: the agent's earlier calls are done, so a late notification of an earlier run doesn't end the resumed one; a message queued for an agent still at work launches nothing new. An agent that keeps background work of its own running for good (a dev server) holds the turn that launched it until it stops, or until your next message: you've seen its interim report, so once you write again it holds nothing and later turns push as usual (its final notification, if it ever comes, is then harmless). Requests from an agent that starts after its parent stopped are still a subagent's (for up to 2 hours). The same holds for a notification that arrives with a tool result while the main conversation is still working, and for the Workflow tool, which always runs in the background. Background Bash commands (`run_in_background`) notify the same way but don't hold the turn, since a dev server never stops: a main conversation that stops while one runs ends its turn.
- A failure push waits `failureHoldSeconds` (60 by default) and is dropped if the conversation goes on, since agents retry 429s and 5xx on their own and Esc reaches magpie as a failure too.
- When you stop Claude Code yourself (Esc while the model answers or while a tool runs), the gateway learns it from Claude Code's interrupt note in the next request that reaches magpie (`[Request interrupted by user]` or `[Request interrupted by user for tool use]`): the old turn is closed as `⏹ Claude Code interrupted · <project>` with the time from its start to that request, sent under the same `minMinutes` / `cooldownSeconds` rules as other pushes, and a `failed` screen event carrying `interrupted: true` and `by: "tool" | "reply"`, then the new turn starts fresh. Only what reaches the gateway is read — no client files are opened — so it works the same when magpie runs on a gateway and Claude Code connects from another machine. Esc itself sends no request, so the notification arrives when you next type; a reply stopped with Esc still reaches magpie as a failed request, and its ❌ failure push goes out after `failureHoldSeconds` if the next message does not arrive within the hold. Turn it off with `interrupts: false`. Other agents that do not write Claude Code's note keep the old behavior (failure hold / restart on a new message).
- One push per conversation per `cooldownSeconds`.
- Only requests magpie marks as `local` by default: an agent on this computer that uses no gateway key. Requests with a named gateway key (`gateway-key`, which may be a friend's, and includes magpie's sharing key) and requests from another device (`remote`) are left out unless `allOrigins` is on.

## Accounts to sign in again

When a subscription account in use stops working until you sign in again — a Codex sign-in revoked or refused on refresh, a Claude or Copilot sign-in lapsed, a plugin account whose sign-in expired — magpie tells its hooks once (`onSignIn`, Magpie 0.1.3443 or newer), and this plugin pushes:

```
⚠️ Codex account me@example.com signed out
Sign in again in magpie.
```

A Claude sign-in that ends within days is pushed the same way ("sign-in ends in 3 days"). It's on by default (`accounts`), to the same channels, in `lang`; the same account and state is pushed at most once per `accountCooldownMinutes`. The push carries the provider and the account's name as magpie shows it, nothing else: no token, no reason text from the vendor.

The hook changes nothing in a request, and sending never holds one up: it returns at once and posts in the background, with a 10-second limit per channel.

## Status screen (ntfy)

Besides the push that closes a turn, the plugin can publish every step of a running turn to one ntfy topic — a live screen you can watch in the ntfy web page, the phone app, or the terminal viewer shipped as `screen.mjs`:

```
[14:02:11] • ▶ Claude Code · my-project
          Model: rock5b/anthropic/deepseek-v4.1-flash-1214[1m]
          From: xinhe-pc

          fix the failing test in turn.mjs
[14:02:12] • 🏷️ 修复失败的测试 · my-project
          会话标题: 修复失败的测试
[14:02:19] • 🔧 Bash · my-project
          npm test
[14:02:24] • 💭 继续思考 · my-project
          Bash · 5 s
[14:02:31] • 🔧 Read · my-project
          /home/ted/code/my-project/turn.mjs
[14:03:02] ● ✅ Claude Code 完成 · my-project
          用时 51 秒
          模型: rock5b/anthropic/deepseek-v4.1-flash-1214[1m]
          上下文: 169,676 tokens · 缓存命中: 93.8%
```

Events (not gated by `minMinutes` or `cooldownSeconds`; those are for the closing push):

| event | when | shows |
|---|---|---|
| start | a turn opens (your words reach the model) or you send a new message mid-turn | `▶ <agent> · <project>`, the model, where the request came from (`caller.via`), and with `showQuery` your question and the session title once known |
| title | Claude Code's automatic session title: the initial title at the start, and the kebab-case session name Claude Code asks for when the conversation is renamed (seen after leaving plan mode; it replaces the earlier title, so the event carries `previousTitle`; asking again and getting the same title sends nothing; `showQuery` off leaves it out) | `🏷️ <session title> · <project>`, the new `sessionTitle` and, when it changed, `previousTitle`; later events of that session carry `sessionTitle` too |
| tool | the model's reply asks for tools | `🔧 <Tool> ×n · <project>`, and with `showInputs` each call's brief: Bash's command, Read/Write/Edit's file, Grep/Glob's pattern, WebFetch's url, WebSearch's query, Agent's description, any other tool's arguments as JSON |
| resume | the next request carries the tool result: the tool is done and the model thinks again | `💭 thinking · <project>`, with the tool and how long it ran |
| waiting | the reply ended, but the Claude Code background agents it launched are still running | `⏳ waiting for background agents · <project>` |
| heartbeat | every `heartbeatSeconds` while the turn is quiet (`0` turns it off) | `⏱ running · <elapsed> · <project>`, the current step, and with `showQuery` your question |
| done / failed | the turn ends (a failure after the `failureHoldSeconds` hold, like the push); after an Esc in Claude Code, the next request's interrupt note closes the old turn as `failed` with `interrupted: true` and `by: "tool" \| "reply"`, titled `⏹ Claude Code interrupted · <project>` | the same ✅/❌ message the channels get |

Once the turn has a model reply, every event of it also carries the context and cache figures of that latest reply: `contextTokens` (prompt + cache reads + cache writes + output tokens), `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens` and `cacheHitPercent` (`cacheReadTokens / (inputTokens + cacheReadTokens + cacheWriteTokens) × 100`). With `contextWindow` set (tokens, `0` turns it off) they are joined by `contextWindow` and `contextPercent` (`contextTokens / contextWindow × 100`). The human text shows the same as one line, e.g. `Context: 169,676 tokens · Cache hit: 93.8%`. These are counts from the gateway's own reply, not estimates; the same numbers go into the ending push's body.

The screen's options, nested under `screen`:

```jsonc
"screen": {
  "enabled": false,          // on with a topic below
  "server": "",              // default: the first ntfy channel's server, else https://ntfy.sh
  "topic": "magpie-claude-status",
  "token": "",               // Bearer token, if the server asks for one
  "heartbeatSeconds": 60,    // 0 turns the heartbeat off
  "showQuery": true,         // include your last question (ctx.query) and Claude Code's session title
  "showInputs": true,        // include the brief tool inputs (file paths, commands, …)
  "format": "json",          // "json": the message is the event as JSON; "text": human lines
  "contextWindow": 0         // tokens, 0 off: adds contextWindow + contextPercent to events and the %
}
```

The screen is sent only to its own topic, never to the channels; the page's top switch (`enabled: false`) or `screen.enabled: false` turns it off. A subagent's steps are left out, like its pushes.

Several Claude Code sessions can run at once on the one topic. Each is its own turn, keyed by magpie's session id: its own `turn` id, its own `seq` (1, 2, …), its own heartbeat and its own `project` / `session` on every event. Every title ends with the project, and `screen.mjs` tags each line `[project#turn]` (colored per turn) while more than one turn is open, so interleaved events of different sessions don't get mixed up:

### Structured events

Every message on the topic is a structured event. The ntfy envelope is JSON as always (`GET <server>/<topic>/json` or `/sse` streams one JSON object per line: `id`, `time`, `event`, `topic`, `title`, `message`, `priority`, `tags`), and with `format: "json"` (the default) its `message` is the event as a JSON object — ntfy drops any fields of its own beyond the envelope, so the event is the message:

```json
{"v":1,"kind":"tool","seq":2,"time":1798337300000,"turn":"k3f9a1x2","agent":"claude","agentName":"Claude Code","model":"rock5b/anthropic/deepseek-v4.1-flash-1214[1m]","project":"my-project","cwd":"/home/ted/code/my-project","via":["xinhe-pc"],"session":"d34b8b92-…","tools":["Bash"],"count":1,"calls":[{"name":"Bash","brief":"npm test"}],"title":"🔧 Bash","text":"npm test"}
```

Every event has: `v` (schema version, 1), `kind` (`start`, `title`, `tool`, `resume`, `waiting`, `heartbeat`, `done`, `failed`), `seq` (1, 2, … within the turn), `time` (ms since the epoch), `turn` (opaque id of the turn: the same for all its events; a new one when the next run starts, while a new message mid-turn keeps it and sends `start` with `restarted: true`), `agent` and `agentName`, `model`, `project` and `cwd`, `via` (the computers the request came through, `[]` on the gateway's own computer), `session` (the agent's session id), `sessionTitle` (once Claude Code has named the session, with `showQuery` on: every later event of it carries the latest title), optional context/cache fields (`contextTokens`, `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `cacheHitPercent`, plus `contextWindow`/`contextPercent` when `contextWindow` is set; present once the turn has had a model reply), and the human `title` and `text` the terminal viewer shows (`text` is the `message` of `format: "text"`). Then, by kind:

| kind | own fields |
|---|---|
| start | `query` (your question, with `showQuery`), `restarted: true` when a new message from you started the turn over |
| title | `sessionTitle` (the session title Claude Code's model just wrote), `previousTitle` (when it replaced an earlier title) |
| tool | `tools` (distinct names), `count`, `calls: [{name, brief}]` (`brief` is "" with `showInputs` off) |
| resume | `tool` (e.g. `"Bash + Read"`), `tools`, `elapsedMs`, `seconds` |
| waiting | `background` (how many background agents are still out) |
| heartbeat | `state` (`"tool"`, `"waiting"` or `"thinking"`), `tool` (when a tool runs), `elapsedMs`, `seconds`, `query` (with `showQuery`) |
| done / failed | `ok`, `elapsedMs`, `seconds`, `excerpt` (when `includeText` adds one) |

Reading it:

```sh
# every finished turn, as NDJSON
node screen.mjs --server http://192.168.31.36:18080 --topic magpie-claude-status --json --poll | jq -c 'select(.event.kind=="done")'
# or straight from ntfy
curl -s "http://192.168.31.36:18080/magpie-claude-status/json?poll=1&since=all" | jq -c 'select(.event=="message") | .message | fromjson | select(.kind=="done")'
```

The full wire protocol — starting with what the screen can send (the eight events), then the envelope, every field of every kind, ordering and reading rules, versioning — is in [PROTOCOL.md](./PROTOCOL.md) (Chinese), with the event schema in [protocol.schema.json](./protocol.schema.json).

With `format: "text"` the message is the human lines instead (what the ntfy app shows cleanly); the envelope's `title`, `priority` and `tags` are the same either way.

### Terminal viewer

`screen.mjs` (in this package) subscribes to the topic and prints each event; Node 18+ or Bun, no dependencies:

```sh
node screen.mjs --server http://192.168.31.36:18080 --topic magpie-claude-status
# or: NTFY_SERVER=… NTFY_TOPIC=… NTFY_TOKEN=… node screen.mjs
node screen.mjs --server … --topic … --poll      # print what the topic holds, then exit
node screen.mjs --server … --topic … --json      # one {id, time, topic, title, priority, tags, event} JSON per message
node screen.mjs --server … --topic … --raw       # also print the ntfy JSON envelope
```

It reads ntfy's JSON stream (`GET <server>/<topic>/json`), renders structured events as the same human lines, and reconnects with a backoff from 1 s to 30 s. `--no-color` (or `NO_COLOR`) turns colors off; a pipe to a file gets plain text. The same topic shows in the ntfy web page (`<server>/<topic>`) and the phone app.

### On a gateway (remote magpies)

Run the plugin on the Magpie gateway the other computers forward to: requests relayed by another magpie arrive with `origin: "gateway-key"` (or `"remote"`), `agent: "magpie"`, the real client in `caller.agent` (`"claude"`) and the computers in `caller.via` (`["xinhe-pc"]`). The plugin reads the agent from `caller.agent` when present (also for `agents` and the push's agent name), shows `caller.via` as `From` in the start event, and needs `allOrigins: true` to handle those requests:

```sh
magpie plugin add github:xin5683/magpie-gateway-notify
magpie plugin options notify '{"enabled":true,"channels":[],"allOrigins":true,"lang":"zh","screen":{"enabled":true,"server":"http://192.168.31.36:18080","topic":"magpie-claude-status","heartbeatSeconds":60,"showQuery":true,"showInputs":true}}'
magpie plugin update        # after a new commit is pushed
```

If GitHub is slow from the gateway, `MAGPIE_MIRRORS=on MAGPIE_GITHUB_MIRROR=https://v4.gh-proxy.org` makes magpie's downloads fall back to a mirror.

## The page

The plugin has a page in magpie's sidebar (Plugins group): add, edit and pause channels, set when it sends, turn every push on or off, and set up the status screen (server, topic, token, heartbeat, privacy switches), without editing a file. The switch at the top is the `enabled` option; the rest of the page edits the options below and saves them whole, so a field it has no box for (a webhook's `headers`, a Gotify channel's `extras`) is kept. Pushes are never sent from the page itself. Saving restarts the plugin host (magpie does that for every options change), so open turns held in memory are forgotten.

The bottom of the page shows a troubleshooting log: the latest 500 turn, send and error entries, kept in memory and cleared when the plugin restarts. Channel URLs, tokens and reply text are never written to it. The page is served by a small loopback service of the plugin (`main.mjs`, service in `service.mjs`, port `3499`, option `port`) so it can read these logs; it stays on `127.0.0.1` and magpie's web mode proxies it behind its login.

## Options

```jsonc
{
  "enabled": true,                 // false: nothing is sent, channels stay
  "channels": [                    // one or more; each sends the same push
    { "type": "ntfy", "topic": "…", "server": "https://ntfy.sh", "token": "…", "priority": 3 },
    { "type": "bark", "key": "…", "server": "https://api.day.app", "group": "magpie", "sound": "…" },
    { "type": "gotify", "server": "https://push.example.com", "token": "…", "extras": { "client::display": { "contentType": "text/markdown" } } },
    { "type": "serverchan", "key": "SCT… or sctp…" },
    { "type": "feishu", "webhook": "https://open.feishu.cn/open-apis/bot/v2/hook/…", "secret": "…" }, // an interactive card
    { "type": "dingtalk", "webhook": "https://oapi.dingtalk.com/robot/send?access_token=…", "secret": "SEC…" },
    { "type": "wecom", "webhook": "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…" },
    { "type": "telegram", "token": "123:abc", "chatId": 42 },
    { "type": "webhook", "url": "https://…", "headers": { "authorization": "…" } }
  ],
  "minMinutes": 3,                 // shorter turns send nothing; 0 sends every one
  "cooldownSeconds": 30,
  "errors": true,                  // push a turn that ends in a failed request
  "interrupts": true,              // close a Claude Code turn stopped with Esc as interrupted when the next request carries its note
  "failureHoldSeconds": 60,        // wait this long before a failure push; a retry cancels it
  "agents": [],                    // empty: every agent; else only these ids ("claude", "codex", …)
  "allOrigins": false,             // also gateway-key and remote requests
  "includeText": false,            // add the start of the model's last answer
  "maxTextLength": 200,
  "accounts": true,                // push an account that needs signing in again
  "accountCooldownMinutes": 60,
  "lang": "en",                    // "en" or "zh"
  "screen": {                      // the status screen: every step of a running turn on an ntfy topic
    "enabled": false, "server": "", "topic": "", "token": "",
    "heartbeatSeconds": 60, "showQuery": true, "showInputs": true, "format": "json", "contextWindow": 0
  }
}
```

Optional fields are shown with their defaults where they have one. A channel missing what it needs (a topic, a key, a webhook) is skipped; `"off": true` turns one off without deleting it. Feishu's and DingTalk's `secret` is the robot's signing secret (签名校验 / 加签), used when the robot asks for it. Feishu pushes arrive as an interactive card (card JSON 2.0, Feishu client 7.20 or newer): the header names the task — the project folder — and is green for a finished turn, red for a failed one, orange for an interrupted turn or sign-in; the agent, duration and model are tiles below it, and with `includeText` the start of the reply sits in a collapsible panel beneath them — in plain text, so a reply can neither restyle the card nor inject card markdown. Gotify's `priority` falls back to the application's default when omitted; its `extras` accepts an object of `namespace::action` keys (e.g. `{"client::display": {"contentType": "text/markdown"}}`). `webhook` posts `{title, body, event}` where `event` is `{kind, agent, model, project, seconds}` (plus `sessionTitle` once Claude Code has named the session), or for an account `{kind: "signed-out" | "ending", provider, account, endsAt}`. `project` is present on every turn event; `sessionTitle` is cached per session (by base and session id) and appears on every later event and push, including interrupted turns.

## Privacy

By default a push carries the agent, the project folder's name, the model and how long the turn took — no prompt, no reply, no file contents. `includeText` adds the first `maxTextLength` characters of the model's last answer; leave it off when a channel isn't yours alone. A push goes only to the channels you list. Pick an ntfy topic nobody can guess, or use your own ntfy server with a token: anyone who knows a topic on ntfy.sh can read it.

The status screen does show your words by default: `screen.showQuery` adds the user's last message (`ctx.query`) to the start and heartbeat events and Claude Code's automatic session title (the `title` event and the `sessionTitle` field, which its model writes from your conversation), and `screen.showInputs` adds the brief tool inputs (a Bash command, a file path, a search pattern). Turn both off to keep the screen to names and timings, or put the screen on a topic only you can read (your own ntfy server with a token, `screen.token`). The screen's topic is separate from the channels' topics.

## How it runs

One of magpie's asynchronous gateway hooks (`magpie.hooks`, Magpie 0.1.1273 or newer), in magpie's Bun host. Open turns are kept in memory, by magpie's conversation id (else the agent and its folder); a magpie restart forgets them, so a turn running across one sends nothing. The reply is read in the agent's own API — Anthropic Messages, Responses, Chat completions or Gemini. Nothing is imported from npm.

## Test

```sh
bun test
```

The tests run the hooks as the gateway calls them, with every channel faked: no network and no account. Compaction and background agents are tested on request bodies recorded from the real `claude` 2.1.316 (`fixtures/claude-2.1.316`, long system reminders and tool schemas cut short, block order and shape as sent): `claude -p` (and the interactive TUI, which sends the same) with a sandbox `HOME` / `CLAUDE_CONFIG_DIR` and `ANTHROPIC_BASE_URL` at a local recording endpoint that scripts the replies, no API key needed. Codex compaction and subagents are tested the same way on bodies from the real `codex` 0.166.0 (`fixtures/codex-0.166.0`, developer instructions and tool schemas cut): `codex exec` with a custom provider (local compaction) and with `openai_base_url` (remote compaction), and the TUI for a subagent that outlives its parent's turn. The `agent-busy`, `agent-two`, `workflow`, `bash-background`, `agent-foreground`, `agent-interim`, `sendmessage` and `late-message` fixtures are whole runs, every request in the order sent (the last three from the TUI, so Claude Code stays up for the agent's second notification). The same rigs re-recorded them against `claude` 2.1.325 (`fixtures/claude-2.1.325`: a background agent with its progress-summary requests, from the TUI, which turns them on; an interim agent; `SendMessage` to a finished and to a running agent; `/compact` twice in a row and `/compact` again after a message, from the TUI; auto-compaction with `CLAUDE_CODE_AUTO_COMPACT_WINDOW`) and `codex` 0.169.0 (`fixtures/codex-0.169.0`, with the request headers that mark subagents: a plain turn, a subagent waited for and one that outlives its parent's turn and rides in with your next message, local and remote compaction, a message queued with Tab and one steered into a running turn). `fixtures/claude-2.1.330` holds a background agent's run from the TUI twice: once with the transcript-forked summaries, once with the notes-based ones (an `sk-ant-api…` shaped key, so the small fast model writes them). `fixtures/claude-2.1.358/session-name-01.json` is Claude Code 2.1.358's kebab-case session-name request, captured from the TUI through a recording proxy right after a plan-mode exit was approved; its reply is `{"name":"…"}`.
