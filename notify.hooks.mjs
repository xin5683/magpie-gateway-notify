// notify as magpie's asynchronous gateway hooks (package.json magpie.hooks):
// a push to your phone or team chat when an agent's turn is over — the
// model answered and asked for no more tools — after the turn ran long
// enough to be worth one, or when it ended in a failure.
//
// onRequest marks when a turn opens (the user's own words reach the model,
// not a tool's result) and changes nothing. A conversation is the session
// plus its first user message, so a subagent sharing its parent's session is
// a conversation of its own, and never sends a push. onResponse reads the finished
// reply; when it closes a turn that ran at least minMinutes, it hands the
// message to the channels and returns at once. Nothing here throws, and
// nothing is awaited on the request's path: a broken channel must never
// touch the request.
import { hasTools, opensTurn, ending, firstWords, compacting, continued, background, subagent, progressSummary, recap, titleAsk, toolCalls, toolBrief, usageOf } from "./turn.mjs"
import { interruptNote } from "./interrupts.mjs"
import { send, usable } from "./channels.mjs"
import { cleanTitle, createTitleBook } from "./titles.mjs"
import { log, errorText, touchSend, sending } from "./logs.mjs"

function noteError(area, e) {
  log("error", area, `钩子异常: ${errorText(e)}`)
}
function turnLog(turn) {
  return {
    turn: turn?.id ?? "",
    agent: turn?.agent ?? "",
    project: turn?.cwd ? String(turn.cwd).replace(/[\\/]+$/, "").split(/[\\/]/).pop() : "",
    session: turn?.session ?? "",
  }
}

const MAX_TURNS = 500
const STALE = 24 * 3600 * 1000
// a conversation unseen this long no longer makes a new one nested: the agent
// was quit mid-tool, or its reply was dropped
const ACTIVE = 15 * 60 * 1000
// a background agent may run long with no word from its parent
const BACKGROUND = 2 * 3600 * 1000

// open conversations: key -> { key, base, start, seen, agent, model, cwd, via, query, busy, waiting, nested, failed, background, compactedAt, lastTool, heartbeat, paused }
//   base     the session (or agent and folder) the conversation runs in
//   seen     when magpie last saw a request or reply of it
//   agent    the agent the user talks to (ctx.caller.agent when another
//            magpie passed the request on, else ctx.agent)
//   via      the computers the request came through (ctx.caller.via)
//   query    the user's last own words (ctx.query), for the status screen
//   busy     requests of it whose onResponse hasn't come yet
//   waiting  its last reply asked for a tool, so the agent is running one now
//   nested   it first showed up while another top-level conversation in the
//            same session was busy or waiting: a subagent, which never pushes
//   failed   { at, timer } while a failure push is held back
//   background  the Claude Code background agents it launched (or resumed
//            with SendMessage) that haven't reported back, tool_use_id ->
//            { agent, interim }: the turn isn't over until they have. interim:
//            the agent's last notification said it would notify again; the
//            user's next message drops it, since they have seen that report
//   compactedAt  when it last asked for a compaction summary, so the
//            conversation that goes on from the summary can find it
//   lastTool { names, at } the tool calls the last reply asked for, while the
//            agent runs them: the status screen's resume and heartbeat read it
//   heartbeat  the status screen's heartbeat timer while the turn runs
//   paused   the status screen already said the turn waits for background agents
const turns = new Map()
// the newest top-level conversation per base, for requests that carry no
// user message to tell them apart (a Responses request continuing by id)
const latest = new Map()
// last notification by conversation, for the cooldown
const sentAt = new Map()
// Claude Code's session titles per session (titles.mjs): the current title,
// a title held for the session's first start, and the last ended turn
const titleBook = createTitleBook({ limit: MAX_TURNS, stale: STALE })
// last sign-in push by provider, account and state, for its cooldown
const accountSentAt = new Map()

let now = () => Date.now()
let later = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t }
let cancel = (t) => clearTimeout(t)
let pending = new Set()

export const defaults = {
  enabled: true,
  channels: [],
  minMinutes: 3,
  cooldownSeconds: 30,
  errors: true,
  // the user stopped the turn (Esc in Claude Code): when the next request
  // carries Claude Code's interrupt note, the old turn closes as interrupted
  // (push + screen terminal event) instead of being restarted as a new turn.
  // Only what reaches the gateway is read; the client's files are never
  // needed, so a remote gateway works the same as a local one.
  interrupts: true,
  failureHoldSeconds: 60,
  agents: [],
  allOrigins: false,
  includeText: false,
  maxTextLength: 200,
  lang: "en",
  accounts: true,
  accountCooldownMinutes: 60,
  // the status screen: every step of a running turn published to an ntfy
  // topic (start, title, tool, resume, waiting, heartbeat, done, failed), off
  // until enabled with a topic. heartbeatSeconds 0 turns the heartbeat off.
  // format "json": the message is the event as JSON (for programs); "text":
  // the human lines. showQuery off leaves the user's words out, and with
  // them Claude Code's session title, which is generated from them.
  // contextWindow (tokens, 0 off) adds the context's share of it to events.
  screen: { enabled: false, server: "", topic: "", token: "", heartbeatSeconds: 60, showQuery: true, showInputs: true, format: "json", contextWindow: 0 },
}

const words = {
  en: {
    done: "done", failed: "failed", interrupted: "interrupted", took: "took", model: "Model", agent: "Agent", h: "h", min: "min", s: "s",
    via: "From", thinking: "thinking", running: "running", waiting: "waiting for background agents", background: "background agents", tool: "Tool",
    sessionTitle: "Session title", previousTitle: "Previous title",
    context: "Context", cacheHit: "Cache hit", tokens: "tokens",
    signedOut: (p, a) => `${p} account ${a} signed out`,
    ending: (p, a, d) => `${p} account ${a}: sign-in ends in ${d} day${d === 1 ? "" : "s"}`,
    signInAgain: "Sign in again in magpie.",
  },
  zh: {
    done: "完成", failed: "失败", interrupted: "已中断", took: "用时", model: "模型", agent: "Agent", h: "小时", min: "分钟", s: "秒",
    via: "来源", thinking: "继续思考", running: "运行中", waiting: "等待后台代理", background: "后台代理", tool: "工具",
    sessionTitle: "会话标题", previousTitle: "原会话标题",
    context: "上下文", cacheHit: "缓存命中", tokens: "tokens",
    signedOut: (p, a) => `${p} 账号 ${a} 已登出`,
    ending: (p, a, d) => `${p} 账号 ${a} 的登录将在 ${d} 天后失效`,
    signInAgain: "请在 magpie 中重新登录。",
  },
}

const names = {
  claude: "Claude Code", "claude-desktop": "Claude Desktop", codex: "Codex", gemini: "Gemini CLI", opencode: "OpenCode",
  qwen: "Qwen Code", crush: "Crush", goose: "Goose", cursor: "Cursor", kimi: "Kimi Code", pi: "Pi", droid: "Droid",
}

export function options(raw) {
  const o = { ...defaults, ...(raw && typeof raw === "object" ? raw : {}) }
  o.channels = (Array.isArray(o.channels) ? o.channels : o.channels ? [o.channels] : []).filter(usable)
  o.agents = Array.isArray(o.agents) ? o.agents.map(String) : typeof o.agents === "string" && o.agents ? o.agents.split(",").map((s) => s.trim()) : []
  o.minMinutes = Math.max(0, Number(o.minMinutes) || 0)
  o.cooldownSeconds = Math.max(0, Number(o.cooldownSeconds) || 0)
  o.failureHoldSeconds = Math.max(0, Math.min(600, Number(o.failureHoldSeconds ?? defaults.failureHoldSeconds) || 0))
  o.maxTextLength = Math.max(0, Math.min(2000, Number(o.maxTextLength) || 0))
  o.enabled = o.enabled !== false
  o.interrupts = o.interrupts !== false
  // the page's switch: off sends nothing, whatever the channels
  if (!o.enabled) o.channels = []
  const sc = o.screen && typeof o.screen === "object" ? o.screen : {}
  o.screen = {
    enabled: sc.enabled === true && o.enabled,
    server: typeof sc.server === "string" ? sc.server.trim() : "",
    topic: typeof sc.topic === "string" ? sc.topic.trim() : "",
    token: typeof sc.token === "string" ? sc.token.trim() : "",
    heartbeatSeconds: Math.max(0, Math.min(3600, Number(sc.heartbeatSeconds ?? defaults.screen.heartbeatSeconds) || 0)),
    showQuery: sc.showQuery !== false,
    showInputs: sc.showInputs !== false,
    format: sc.format === "text" ? "text" : "json",
    contextWindow: Math.max(0, Math.min(10_000_000, Number(sc.contextWindow ?? defaults.screen.contextWindow) || 0)),
  }
  o.accounts = o.accounts !== false
  o.accountCooldownMinutes = Math.max(0, Number(o.accountCooldownMinutes ?? defaults.accountCooldownMinutes) || 0)
  if (!words[o.lang]) o.lang = "en"
  return o
}

// where a request runs: magpie's session id when it has one, else the agent
// in its folder. Claude Code's subagents share their parent's session.
const baseOf = (ctx) => ctx?.session ? `s:${ctx.session}` : who(ctx) && ctx?.cwd ? `a:${who(ctx)}|${ctx.cwd}` : ""

// the agent the user is talking to: a request another magpie passed on
// carries agent "magpie" and names the real agent in caller.agent
const who = (ctx) => (typeof ctx?.caller?.agent === "string" && ctx.caller.agent) || ctx?.agent || ""
// the computers a request came through (caller.via: the agent's first; empty
// when the agent runs on this computer)
const viaOf = (ctx) => {
  const v = ctx?.caller?.via
  if (Array.isArray(v)) return v.filter((x) => typeof x === "string" && x)
  return typeof v === "string" && v ? [v] : []
}
const agentLabel = (agent) => names[agent] ?? (agent ? agent[0].toUpperCase() + agent.slice(1) : "Agent")
const modelOf = (ctx, body) => ctx?.model ?? body?.model ?? ""
const sessionOf = (ctx) => typeof ctx?.session === "string" ? ctx.session : ""
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
const projectOf = (turn) => turn.cwd ? turn.cwd.replace(/[\\/]+$/, "").split(/[\\/]/).pop() : ""
// once Claude Code has named the session, every later event and push of it
// carries the cached title; look it up by base, then by session id
const sessionTitleOf = (turn) => titleBook.title(turn?.base, turn?.session)
// every screen title ends with the project, so several sessions running at
// once on the same topic can still be told apart in the ntfy app
const titled = (title, turn) => { const p = projectOf(turn); return p ? `${title} · ${p}` : title }
const oneLine = (s, max) => {
  const flat = String(s ?? "").replace(/\s+/g, " ").trim()
  return max > 0 && flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

// the status screen's own ntfy channel: its topic; its server, or the first
// ntfy channel's, or ntfy.sh; its token when it has one
function screenChannel(o) {
  if (!o.screen?.enabled || !o.screen.topic) return null
  const first = o.channels.find((c) => c.type === "ntfy" && c.server)
  const c = { type: "ntfy", topic: o.screen.topic, server: o.screen.server || first?.server || "https://ntfy.sh" }
  if (o.screen.token) c.token = o.screen.token
  return usable(c) ? c : null
}

// a short, stable hash (FNV-1a) of a conversation's first words
function hash(s) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(36)
}

// magpie's request origins (gatewayOrigin): "local" is an agent on this
// computer with no gateway key; "gateway-key" is any named key, which may be
// someone else's; "remote" is another device. Only "local" counts as yours,
// unless allOrigins.
const ownOrigin = (ctx, o) => o.allOrigins || ctx?.origin == null || ctx.origin === "local"

function forget(key) {
  const t = turns.get(key)
  if (t?.failed) cancel(t.failed.timer)
  if (t?.heartbeat) cancel(t.heartbeat)
  if (t) { t.heartbeat = null; t.failed = null }
  turns.delete(key)
}

function stopBeat(turn) {
  if (turn.heartbeat) cancel(turn.heartbeat)
  turn.heartbeat = null
}

function prune(t) {
  for (const [k, v] of turns) if (t - v.start > STALE) forget(k)
  while (turns.size > MAX_TURNS) forget(turns.keys().next().value)
  for (const [k, v] of latest) if (!turns.has(v)) latest.delete(k)
  for (const [k, v] of sentAt) if (t - v > STALE) sentAt.delete(k)
  titleBook.prune(t)
}

// a conversation that shows up while another top-level one in the same
// session is mid-request or running a tool is one that agent started: a
// subagent. Only a real session can say that; a base made of agent and folder
// is often reused by an unrelated conversation later.
const parentActive = (base, t) => base.startsWith("s:") &&
  [...turns.values()].some((v) => v.base === base && !v.nested &&
    (((v.busy > 0 || v.waiting) && t - v.seen < ACTIVE) || (v.background.size > 0 && t - v.seen < BACKGROUND)))

// the conversation a continued one goes on from: the one in its base that
// asked for a compaction summary most recently. A subagent's compaction is
// matched to the subagent, so it stays nested.
function compacted(base, t) {
  let best = null
  for (const v of turns.values()) if (v.base === base && v.compactedAt && t - v.compactedAt < ACTIVE && (!best || v.compactedAt > best.compactedAt)) best = v
  return best
}

export function onRequest(body, ctx) {
  try {
    const o = options(ctx?.options)
    const screen = screenChannel(o)
    if ((!o.channels.length && !screen) || !ownOrigin(ctx, o)) return undefined
    const agent = who(ctx)
    if (o.agents.length && !o.agents.includes(agent)) return undefined
    const base = baseOf(ctx)
    if (screen && onTitleRequest(body, ctx, o, base, agent)) return undefined
    if (!base) return undefined
    const protocol = ctx.protocol
    const first = firstWords(body, protocol)
    const key = first ? `${base}#${hash(first)}` : latest.get(base) ?? `${base}#`
    const t = now()
    if (compacting(body, protocol)) {
      // the summary is not the turn's answer: neither open nor close, but
      // remember which conversation is about to go on under new first words
      const c = turns.get(key)
      if (c) { c.compactedAt = t; c.seen = t }
      return undefined
    }
    // a subagent's progress label (Claude Code 2.1.318+): its end_turn reply
    // would end the subagent's turn, and the subagent's next request would
    // then be taken for a conversation of its own once the parent has been
    // quiet a while, pushing in the middle of the work
    if (progressSummary(body, protocol)) return undefined
    // a session recap (the away summary or /recap): not the user's words
    if (recap(body, protocol)) return undefined
    if (!hasTools(body, protocol)) return undefined
    let turn = turns.get(key)
    // the first request after an Esc carries Claude Code's interrupt note: a
    // turn still open here was cut short by the user (whether the Esc came
    // during the model's reply or while a tool ran)
    if (turn && !turn.nested && o.interrupts) {
      const cut = interruptNote(body, protocol)
      if (cut) {
        log("warn", "turn", "检测到用户中断（Esc）", { ...turnLog(turn), by: cut })
        forget(key)
        closeInterruptedTurn(key, { ...turn }, t, cut, o, screen)
        turn = undefined
      }
    }
    const resumed = !turn && continued(body, protocol)
    if (resumed) {
      const old = compacted(base, t)
      if (old) {
        turns.delete(old.key)
        if (sentAt.has(old.key)) sentAt.set(key, sentAt.get(old.key))
        if (latest.get(base) === old.key) latest.set(base, key)
        old.key = key
        old.compactedAt = 0
        turns.set(key, old)
        turn = old
      }
    }
    let opened = false
    let restarted = false
    if (turn?.failed) {
      // the agent retried, or the user went on after Esc: the failure was
      // not the end of the turn
      cancel(turn.failed.timer)
      turn.failed = null
      log("info", "turn", "失败推送已取消，回合继续", turnLog(turn))
    } else if (turn && !resumed && opensTurn(body, protocol) && !turn.nested) {
      turn.start = t // a new message from the user starts the turn over
      restarted = true
      // an agent whose report was interim may never notify again (a dev
      // server): the user has seen the report and moved on, so it holds no
      // later turn
      for (const [k, v] of turn.background) if (v.interim) turn.background.delete(k)
    } else if (!turn) {
      const nested = subagent(body, protocol) || parentActive(base, t)
      turn = {
        key, base, start: t, seen: t, agent, model: modelOf(ctx, body), cwd: ctx.cwd ?? "", via: viaOf(ctx), query: "",
        session: sessionOf(ctx), id: hash(`${key}|${t}`), seq: 0,
        busy: 0, waiting: false, nested, failed: null, background: new Map(), compactedAt: 0, lastTool: null, heartbeat: null, paused: false, usage: null,
      }
      turns.set(key, turn)
      if (!nested) { latest.set(base, key); opened = true }
      prune(t)
    }
    // a turn opened by a request that lacked the work folder (some adapters
    // leave it out of the first call) takes the project name from later ones
    if (turn && !turn.nested && !turn.cwd && typeof ctx.cwd === "string" && ctx.cwd) turn.cwd = ctx.cwd
    if (turn && !turn.nested && !turn.session && typeof ctx.session === "string" && ctx.session) turn.session = ctx.session
    if (turn && !turn.nested && opened) log("info", "turn", "回合开始", turnLog(turn))
    else if (turn && !turn.nested && restarted) log("info", "turn", "用户发来新消息，回合重新开始", turnLog(turn))
    const bg = background(body, protocol)
    if (restarted || bg.launched.length || bg.stopped.length || bg.interim.length) turn.paused = false
    for (const id of bg.launched) {
      const bgAgent = bg.agents[id] ?? ""
      // an agent runs once at a time: a SendMessage that resumes it replaces
      // the calls it was out under before, so their late notifications match
      // nothing and can't end the resumed run
      if (bgAgent) for (const [k, v] of turn.background) if (k !== id && v.agent === bgAgent) turn.background.delete(k)
      turn.background.set(id, { agent: bgAgent, interim: false })
    }
    // a notification names the call that launched or last resumed the agent
    // (its tool-use id), and ends that call only; one that names only the
    // agent (background() gives its task-id then) ends every call it is out under
    const match = (id, k, v) => k === id || v.agent === id
    for (const id of bg.interim) for (const [k, v] of turn.background) if (match(id, k, v)) v.interim = true
    for (const id of bg.stopped) for (const [k, v] of turn.background) if (match(id, k, v)) turn.background.delete(k)
    turn.waiting = false
    turn.busy++
    turn.seen = t
    if (ctx.state) ctx.state.notify = { turn }
    // the status screen: a new turn (or the user's new message) starts the
    // conversation's events; a request carrying a tool result means the tool
    // is done and the model is thinking again
    if (screen && !turn.nested) {
      const q = typeof ctx.query === "string" ? ctx.query.trim() : ""
      if (opened || restarted) {
        turn.query = q
        turn.lastTool = null
        screenStart(o, screen, turn, restarted)
        if (opened) emitPendingTitle(o, screen, turn)
      } else if (q && !resumed) {
        turn.query = q
      }
      if (!opened && !restarted && turn.lastTool) {
        const lt = turn.lastTool
        turn.lastTool = null
        screenResume(o, screen, turn, lt.names, t - lt.at)
      }
      beat(o, screen, turn)
    }
  } catch (e) { noteError("onRequest", e) }
  return undefined
}

export function onResponse(reply, ctx) {
  try {
    const pending = ctx?.state?.notify
    // a session-title side request: publish its title, never touch a turn
    if (pending?.title && !pending.turn) { titleReply(reply, ctx, pending.title); return }
    const turn = pending?.turn
    if (!turn) return
    turn.busy = Math.max(0, turn.busy - 1)
    turn.seen = now()
    const key = turn.key
    if (turns.get(key) !== turn) return
    const o = options(ctx?.options)
    const screen = screenChannel(o)
    const protocol = ctx?.protocol
    const failed = ctx?.success === false
    const end = failed ? { done: true, text: "" } : ending(reply, protocol)
    // the reply's token counts: the context and cache figures later events carry
    const usage = failed ? null : usageOf(reply, protocol)
    if (usage) turn.usage = usage
    if (!end.done) {
      turn.waiting = true
      if (screen && !turn.nested && !failed) {
        const calls = toolCalls(reply, protocol)
        if (calls.length) {
          turn.lastTool = { names: calls.map((c) => c.name || "tool"), at: now() }
          screenTool(o, screen, turn, calls)
        }
      }
      return
    }
    // Claude Code's background agents are still at work: the main
    // conversation will be resumed when they stop, and that is the end
    if (!failed && turn.background.size > 0) {
      if (!turn.nested) log("info", "turn", "后台 agent 仍在运行，暂缓结束回合", { ...turnLog(turn), background: turn.background.size })
      if (screen && !turn.nested && !turn.paused) {
        turn.paused = true
        screenWaiting(o, screen, turn)
      }
      return
    }
    if (turn.nested) { forget(key); return }
    if (failed && !o.errors) {
      log("info", "turn", "请求失败，但未开启失败推送", turnLog(turn))
      forget(key)
      return
    }
    const model = ctx?.model ?? turn.model
    if (!failed) {
      forget(key)
      closeTurn(key, { ...turn, model }, now(), true, end.text, o, screen)
      return
    }
    // agents retry 429s and 5xx on their own, and a reply stopped with Esc
    // reaches magpie as a failure too (with no reason to tell them apart):
    // hold the push, and drop it if the conversation goes on
    const at = now()
    stopBeat(turn)
    log("warn", "turn", "请求失败，等待重试或下一条消息", { ...turnLog(turn), holdSeconds: o.failureHoldSeconds })
    const timer = later(() => {
      try {
        if (turns.get(turn.key) !== turn || turn.failed?.timer !== timer) return
        forget(turn.key)
        closeTurn(turn.key, { ...turn, model }, at, false, "", o, screen)
      } catch (e) { noteError("failure timer", e) }
    }, o.failureHoldSeconds * 1000)
    turn.failed = { at, timer }
  } catch (e) { noteError("onResponse", e) }
  return
}

// onSignIn: magpie (0.1.3443 and newer) tells its hooks when a
// subscription account has to be signed in again (a revoked or refused
// sign-in), or when a Claude sign-in ends within three days. magpie says
// each once until the account works again; the cooldown keeps an account
// that flaps between the two from pushing every few minutes.
export function onSignIn(ev, ctx) {
  try {
    const o = options(ctx?.options)
    if (!o.accounts || !o.channels.length || !ev || typeof ev !== "object") return
    if (ev.state !== "signed-out" && ev.state !== "ending") return
    const key = `signin:${ev.provider ?? ""}|${String(ev.account ?? "").toLowerCase()}|${ev.state}`
    if (now() - (accountSentAt.get(key) ?? -Infinity) < o.accountCooldownMinutes * 60_000) return
    accountSentAt.set(key, now())
    for (const [k, v] of accountSentAt) if (now() - v > STALE) accountSentAt.delete(k)
    log("warn", "signin", "账号需要重新登录或登录即将到期", { provider: ev.provider ?? "", state: ev.state })
    dispatch(o.channels, signInMessage(ev, o))
  } catch (e) { noteError("onSignIn", e) }
}

export function signInMessage(ev, o) {
  const w = words[o.lang]
  const provider = String(ev.providerName || ev.provider || "magpie")
  const account = String(ev.account ?? "")
  let days = 0
  if (ev.state === "ending") {
    const at = Date.parse(ev.endsAt ?? "")
    days = Number.isFinite(at) ? Math.max(1, Math.ceil((at - now()) / 86_400_000)) : 1
  }
  const title = `⚠️ ${days ? w.ending(provider, account, days) : w.signedOut(provider, account)}`
  return {
    title, body: w.signInAgain, ok: false, tag: "warning",
    event: { kind: ev.state, provider: ev.provider ?? "", account, ...(ev.endsAt ? { endsAt: ev.endsAt } : {}) },
  }
}

function channelLabel(c, i) {
  return `#${i + 1} ${c && typeof c.type === "string" ? c.type : "?"}`
}

function dispatch(channels, m) {
  if (!Array.isArray(channels) || !channels.length) return
  const kind = m?.event?.kind ?? m?.tag ?? "push"
  const title = oneLine(m?.title ?? "", 80)
  sending(channels.length)
  const job = Promise.all(channels.map((c, i) => {
    const label = channelLabel(c, i)
    const started = Date.now()
    let p
    try { p = Promise.resolve(send(c, m)) } catch (e) { p = Promise.reject(e) }
    return p.then((r) => {
      const ms = Date.now() - started
      if (r?.ok) {
        touchSend(true)
        log("info", "send", `发送成功 · ${label}`, { channel: label, kind, title, ms, ...(r.status ? { status: r.status } : {}) })
      } else {
        touchSend(false)
        log("error", "send", `发送失败 · ${label}: ${r?.error || "unknown"}`, { channel: label, kind, title, ms, ...(r.status ? { status: r.status } : {}) })
      }
      return r
    }).catch((e) => {
      touchSend(false)
      log("error", "send", `发送异常 · ${label}: ${errorText(e)}`, { channel: label, kind, title, ms: Date.now() - started })
      return { ok: false, error: errorText(e) }
    }).finally(() => sending(-1))
  })).catch((e) => {
    log("error", "send", `发送任务异常: ${errorText(e)}`, { kind })
  }).finally(() => pending.delete(job))
  pending.add(job)
}

function notify(key, turn, t, ok, text, o) {
  const ms = t - turn.start
  if (ms < o.minMinutes * 60_000) {
    log("info", "push", "未推送：回合时长不足", { ...turnLog(turn), ms, minMinutes: o.minMinutes })
    return
  }
  if (now() - (sentAt.get(key) ?? -Infinity) < o.cooldownSeconds * 1000) {
    log("info", "push", "未推送：会话推送冷却中", { ...turnLog(turn), cooldownSeconds: o.cooldownSeconds })
    return
  }
  sentAt.set(key, now())
  const m = message(turn, ms, ok, text, o)
  dispatch(o.channels, m)
}

// a turn closed: the closing push, the screen's done/failed, and the turn
// remembered so a title replying after it goes out under its id and seq
function closeTurn(key, snap, t, ok, text, o, screen) {
  log(ok ? "info" : "error", "turn", ok ? "回合结束：完成" : "回合结束：失败", { ...turnLog(snap), ok, ms: Math.max(0, t - snap.start) })
  notify(key, snap, t, ok, text, o)
  screenEnd(o, screen, snap, t, ok, text)
  titleBook.rememberEnded(snap, now())
}

// a turn the user stopped (Esc in Claude Code), seen from the interrupt note
// in the next request: its own push (same minMinutes/cooldown gates as done
// and failed) and a screen terminal event, kind "failed" with interrupted:
// true so readers that only know the eight kinds still see the turn close
// (screen.mjs, notify_gw, the LCD client). The elapsed time runs to the
// request that carried the note, the first moment the gateway can know.
function closeInterruptedTurn(key, snap, t, by, o, screen) {
  const ms = Math.max(0, t - snap.start)
  log("warn", "turn", "回合结束：用户中断", { ...turnLog(snap), by, ms })
  if (o.channels.length && ms >= o.minMinutes * 60_000 && now() - (sentAt.get(key) ?? -Infinity) >= o.cooldownSeconds * 1000) {
    sentAt.set(key, now())
    dispatch(o.channels, interruptedMessage(snap, ms, o, by))
  }
  if (screen) {
    const m = interruptedMessage(snap, ms, o, by)
    sendScreen(o, screen, snap, "failed", m.title, m.body, {
      ok: false, interrupted: true, by, elapsedMs: ms, seconds: Math.round(ms / 1000),
    }, 3, ["warning"])
  }
  titleBook.rememberEnded(snap, now())
}

export function interruptedMessage(turn, ms, o, by = "reply") {
  const w = words[o.lang]
  const agent = agentLabel(turn.agent)
  const project = projectOf(turn)
  const title = `⏹ ${agent} ${w.interrupted}${project ? ` · ${project}` : ""}`
  const fields = [{ label: w.agent, value: agent }, { label: w.took, value: duration(ms, w) }]
  if (turn.model) fields.push({ label: w.model, value: turn.model })
  const st = sessionTitleOf(turn)
  const lines = [`${w.took} ${duration(ms, w)}`]
  if (turn.model) lines.push(`${w.model}: ${turn.model}`)
  if (st) lines.push(`${w.sessionTitle}: ${st}`)
  const ul = usageLine(turn.usage, o.screen.contextWindow, w)
  if (ul) lines.push(ul)
  return {
    title, body: lines.join("\n"), ok: false, tag: "warning", fields, excerpt: "", lang: o.lang,
    event: { kind: "interrupted", by, agent: turn.agent, model: turn.model, project, ...(st ? { sessionTitle: st } : {}), seconds: Math.round(ms / 1000) },
  }
}

// ---- the status screen: every step of a running turn, on one ntfy topic.
// Not gated by minMinutes or the cooldown (those are for the push that closes
// a turn); a failure still waits out failureHoldSeconds, since agents retry.
//
// One event is one ntfy message. The title, priority and tags are the ntfy
// envelope; the content is the event as JSON (screen.format "json", the
// default) so a program can read the topic, or the human lines ("text").
// ntfy keeps nothing beyond its own envelope (unknown JSON fields are
// dropped), so the JSON is the message itself.
//
// Context and cache, from the turn's latest model reply (usageOf):
//   contextTokens     prompt + cache reads + cache writes + output: what the
//                     conversation occupies after this reply
//   inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens   the reply's
//                     own counts (input is the uncached prompt)
//   cacheHitPercent   cacheRead / (input + cacheRead + cacheWrite) × 100
//   contextWindow, contextPercent   only with screen.contextWindow set:
//                     contextTokens / window × 100
function usageFields(u, window) {
  if (!u) return {}
  const prompt = u.input + u.cacheRead + u.cacheWrite
  const contextTokens = prompt + u.output
  const pct = (a, b) => b > 0 ? Math.round((a / b) * 1000) / 10 : 0
  return {
    contextTokens, inputTokens: u.input, outputTokens: u.output,
    cacheReadTokens: u.cacheRead, cacheWriteTokens: u.cacheWrite,
    cacheHitPercent: pct(u.cacheRead, prompt),
    ...(window > 0 ? { contextWindow: window, contextPercent: pct(contextTokens, window) } : {}),
  }
}

const withCommas = (n) => String(Math.max(0, Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ",")

// the same numbers as one line of the human text
function usageLine(u, window, w) {
  if (!u) return ""
  const prompt = u.input + u.cacheRead + u.cacheWrite
  const context = prompt + u.output
  const pct = (a, b) => b > 0 ? Math.round((a / b) * 1000) / 10 : 0
  const used = window > 0
    ? `${withCommas(context)} / ${withCommas(window)} ${w.tokens} (${pct(context, window)}%)`
    : `${withCommas(context)} ${w.tokens}`
  return `${w.context}: ${used} · ${w.cacheHit}: ${pct(u.cacheRead, prompt)}%`
}

function sendScreen(o, ch, turn, kind, title, body, fields, priority, tags) {
  turn.seq = (turn.seq ?? 0) + 1
  // once Claude Code has named the session, every event of it says so
  const known = sessionTitleOf(turn)
  const event = {
    v: 1, kind, seq: turn.seq, time: now(), turn: turn.id ?? "",
    agent: turn.agent, agentName: agentLabel(turn.agent), model: turn.model,
    project: projectOf(turn), cwd: turn.cwd ?? "", via: turn.via ?? [], session: turn.session ?? "",
    ...(known ? { sessionTitle: known } : {}),
    ...usageFields(turn.usage, o.screen.contextWindow),
    ...fields,
  }
  const ok = kind !== "failed"
  if (o.screen.format === "json") {
    const payload = { ...event, title, text: body }
    dispatch([ch], { title, body: JSON.stringify(payload), ok, priority, tags, event: payload })
  } else {
    dispatch([ch], { title, body, ok, priority, tags, event })
  }
}

function screenStart(o, ch, turn, restarted) {
  const w = words[o.lang]
  const project = projectOf(turn)
  const lines = []
  if (turn.model) lines.push(`${w.model}: ${turn.model}`)
  if (turn.via?.length) lines.push(`${w.via}: ${turn.via.join(" → ")}`)
  const st = sessionTitleOf(turn)
  if (st) lines.push(`${w.sessionTitle}: ${st}`)
  const ul = usageLine(turn.usage, o.screen.contextWindow, w)
  if (ul) lines.push(ul)
  const q = o.screen.showQuery ? oneLine(turn.query, 400) : ""
  if (q) { if (lines.length) lines.push(""); lines.push(q) }
  sendScreen(o, ch, turn, "start", `▶ ${agentLabel(turn.agent)}${project ? ` · ${project}` : ""}`, lines.join("\n"), {
    ...(o.screen.showQuery ? { query: q } : {}),
    ...(restarted ? { restarted: true } : {}),
  }, 2, ["arrow_forward"])
}

function screenTool(o, ch, turn, calls) {
  const distinct = [...new Set(calls.map((c) => c.name || "tool"))]
  const title = titled(`🔧 ${distinct.join(" + ")}${calls.length > distinct.length ? ` ×${calls.length}` : ""}`, turn)
  const listed = calls.map((c) => ({ name: c.name || "tool", brief: o.screen.showInputs ? toolBrief(c.name, c.input, 160) : "" }))
  const lines = []
  for (const c of listed) if (c.brief) lines.push(distinct.length > 1 ? `${c.name}: ${c.brief}` : c.brief)
  sendScreen(o, ch, turn, "tool", title, lines.join("\n"), { tools: distinct, count: calls.length, calls: listed }, 2, ["wrench"])
}

function screenResume(o, ch, turn, names, elapsed) {
  const w = words[o.lang]
  const ms = Math.max(0, elapsed)
  const label = names.join(" + ")
  sendScreen(o, ch, turn, "resume", titled(`💭 ${w.thinking}`, turn), label ? `${label} · ${duration(ms, w)}` : "", {
    tool: label, tools: names, elapsedMs: ms, seconds: Math.round(ms / 1000),
  }, 2, ["thought_balloon"])
}

function screenWaiting(o, ch, turn) {
  const w = words[o.lang]
  sendScreen(o, ch, turn, "waiting", titled(`⏳ ${w.waiting}`, turn), `${w.background}: ${turn.background.size}`, { background: turn.background.size }, 2, ["hourglass_flowing_sand"])
}

function screenHeartbeat(o, ch, turn, t) {
  const w = words[o.lang]
  const elapsed = Math.max(0, t - turn.start)
  const state = turn.lastTool ? "tool" : turn.paused && turn.background.size > 0 ? "waiting" : "thinking"
  const tool = turn.lastTool ? turn.lastTool.names.join(" + ") : ""
  const lines = [state === "tool" ? `${w.tool}: ${tool}` : state === "waiting" ? w.waiting : w.thinking]
  if (turn.model) lines.push(`${w.model}: ${turn.model}`)
  const ul = usageLine(turn.usage, o.screen.contextWindow, w)
  if (ul) lines.push(ul)
  const q = o.screen.showQuery ? oneLine(turn.query, 200) : ""
  if (q) lines.push("", q)
  sendScreen(o, ch, turn, "heartbeat", titled(`⏱ ${w.running} · ${duration(elapsed, w)}`, turn), lines.join("\n"), {
    state, ...(tool ? { tool } : {}), elapsedMs: elapsed, seconds: Math.round(elapsed / 1000),
    ...(o.screen.showQuery ? { query: q } : {}),
  }, 2, ["stopwatch"])
}

function screenEnd(o, ch, turn, t, ok, text) {
  if (!ch) return
  const ms = Math.max(0, t - turn.start)
  const m = message(turn, ms, ok, text, o)
  sendScreen(o, ch, turn, ok ? "done" : "failed", m.title, m.body, {
    ok, elapsedMs: ms, seconds: Math.round(ms / 1000), ...(m.excerpt ? { excerpt: m.excerpt } : {}),
  }, ok ? 3 : 4, ok ? ["white_check_mark"] : ["x"])
}

// ---- Claude Code's session title. It names the conversation in a side
// request without tools (titleAsk); its reply is the title (cleanTitle), and
// titles.mjs keeps the per-session memory. The screen publishes the title
// once (kind "title") when it is new or changed, and every later event of
// that session carries it as sessionTitle.

// onRequest: a session-title side request opens no turn; onResponse publishes
// the title it gets back. A title request normally carries the session id but
// not the work folder, so its base may be the session alone (or nothing:
// titleTurn matches it to the one busy turn of its agent). True when the
// request was one.
function onTitleRequest(body, ctx, o, base, agent) {
  if (!o.screen.showQuery || ctx.kind === "subagent" || !titleAsk(body, ctx.protocol)) return false
  if (ctx.state) ctx.state.notify = {
    title: { base, agent, model: modelOf(ctx, body), via: viaOf(ctx), session: sessionOf(ctx) },
  }
  return true
}

// the turn a title reply goes out under: the session's live top-level turn,
// else the last turn of it that ended, else none (the title waits for the
// next start). When the base does not match a turn (a title request and its
// turn can disagree on whether the session id or the work folder was present)
// the session id identifies the turn; a title request with only its agent and
// work folder joins the one recent top-level turn of that agent. Without a
// session id it joins the one recent top-level turn of its agent that is
// mid-request.
function titleTurn(info, t) {
  if (info.base) {
    let live = null
    for (const v of turns.values()) if (!v.nested && v.base === info.base && (!live || v.seen > live.seen)) live = v
    const byBase = live ?? titleBook.endedTurn(info.base)
    if (byBase) return { base: info.base, turn: byBase }
    if (info.session) {
      let liveS = null
      for (const v of turns.values()) if (!v.nested && v.session === info.session && (!liveS || v.seen > liveS.seen)) liveS = v
      const ended = liveS ?? titleBook.endedBySession(info.session)
      if (ended) return { base: ended.base, turn: ended }
      // the turn may have been opened without a session id: adopt the one
      // recent session-less top-level turn of the same agent
      const anon = [...turns.values()].filter((v) => !v.nested && !v.session && v.agent === info.agent && sameList(v.via, info.via) && t - v.seen < ACTIVE)
      if (anon.length === 1) return { base: anon[0].base, turn: anon[0] }
      return { base: info.base }
    }
    const own = [...turns.values()].filter((v) => !v.nested && v.agent === info.agent && sameList(v.via, info.via) && t - v.seen < ACTIVE)
    return own.length === 1 ? { base: own[0].base, turn: own[0] } : { base: info.base }
  }
  const busy = [...turns.values()].filter((v) => !v.nested && v.agent === info.agent && sameList(v.via, info.via) && t - v.seen < ACTIVE && v.busy > 0)
  return busy.length === 1 ? { base: busy[0].base, turn: busy[0] } : { base: "" }
}

function screenTitle(o, ch, turn, text, prev) {
  const w = words[o.lang]
  const lines = [`${w.sessionTitle}: ${text}`]
  if (prev) lines.push(`${w.previousTitle}: ${prev}`)
  sendScreen(o, ch, turn, "title", titled(`🏷️ ${text}`, turn), lines.join("\n"), {
    sessionTitle: text, ...(prev ? { previousTitle: prev } : {}),
  }, 2, ["label"])
}

// right after a new top-level turn's start: a title that replied before any
// turn of its session existed is published now (seq 2)
function emitPendingTitle(o, ch, turn) {
  const p = titleBook.takePending(turn.base, turn.session)
  if (!p || !o.screen.showQuery || sessionTitleOf(turn) !== p.text) return
  screenTitle(o, ch, turn, p.text, p.prev)
}

function titleReply(reply, ctx, info) {
  if (ctx?.success === false) return
  const o = options(ctx?.options)
  const ch = screenChannel(o)
  if (!ch || !o.screen.showQuery) return
  const end = ending(reply, ctx?.protocol)
  if (!end.done) return
  const text = cleanTitle(end.text)
  if (!text) return
  const t = now()
  const found = titleTurn(info, t)
  if (!found.base) return
  const session = info.session || found.turn?.session || ""
  const prev = titleBook.remember(found.base, text, t, session)
  if (prev === null) return // asked again, same title: nothing new to say
  log("info", "title", "会话标题已缓存", { title: text, previous: prev || "", session, base: found.base })
  if (found.turn) { screenTitle(o, ch, found.turn, text, prev); return }
  titleBook.defer(found.base, text, prev, t, session)
}

// the status screen's heartbeat: a timer while a top-level turn runs, re-armed
// on every request of it (a quiet turn beats; one still sending requests is
// already showing its steps). Never for a nested subagent.
function beat(o, ch, turn) {
  stopBeat(turn)
  const every = (o.screen?.heartbeatSeconds ?? 0) * 1000
  if (!ch || every <= 0) return
  const arm = () => {
    turn.heartbeat = later(() => {
      turn.heartbeat = null
      if (turns.get(turn.key) !== turn || turn.failed) return
      try {
        screenHeartbeat(o, ch, turn, now())
      } catch (e) {
        log("error", "heartbeat", `心跳发送异常: ${errorText(e)}`, turnLog(turn))
      } finally {
        if (turns.get(turn.key) === turn && !turn.failed) arm()
      }
    }, every)
  }
  arm()
}

export function duration(ms, w) {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s} ${w.s}`
  const min = Math.round(s / 60)
  if (min < 60) return `${min} ${w.min}`
  const h = Math.floor(min / 60), rest = min % 60
  return rest ? `${h} ${w.h} ${rest} ${w.min}` : `${h} ${w.h}`
}

export function message(turn, ms, ok, text, o) {
  const w = words[o.lang]
  const agent = agentLabel(turn.agent)
  const project = projectOf(turn)
  const title = `${ok ? "✅" : "❌"} ${agent} ${ok ? w.done : w.failed}${project ? ` · ${project}` : ""}`
  const fields = [{ label: w.agent, value: agent }, { label: w.took, value: duration(ms, w) }]
  if (turn.model) fields.push({ label: w.model, value: turn.model })
  const st = sessionTitleOf(turn)
  const lines = [`${w.took} ${duration(ms, w)}`]
  if (turn.model) lines.push(`${w.model}: ${turn.model}`)
  if (st) lines.push(`${w.sessionTitle}: ${st}`)
  const ul = usageLine(turn.usage, o.screen.contextWindow, w)
  if (ul) lines.push(ul)
  let excerpt = ""
  if (o.includeText && text && o.maxTextLength) {
    const flat = text.replace(/\s+/g, " ").trim()
    if (flat) {
      excerpt = flat.length > o.maxTextLength ? `${flat.slice(0, o.maxTextLength)}…` : flat
      lines.push("", excerpt)
    }
  }
  return {
    title, body: lines.join("\n"), ok, fields, excerpt, lang: o.lang,
    event: { kind: ok ? "done" : "failed", agent: turn.agent, model: turn.model, project, ...(st ? { sessionTitle: st } : {}), seconds: Math.round(ms / 1000) },
  }
}

// for tests: forget every turn, pin the clock and the timers, and wait for
// sends in flight
export function reset(clock, timers) {
  for (const k of [...turns.keys()]) forget(k)
  latest.clear(); sentAt.clear(); accountSentAt.clear(); titleBook.clear(); pending = new Set()
  now = clock ?? (() => Date.now())
  later = timers?.later ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t })
  cancel = timers?.cancel ?? ((t) => clearTimeout(t))
}
export const settled = () => Promise.all([...pending])
