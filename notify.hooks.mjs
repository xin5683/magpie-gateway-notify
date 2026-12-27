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
import { hasTools, opensTurn, ending, firstWords, compacting, continued, background, subagent, progressSummary, recap, titleAsk, toolCalls, toolBrief } from "./turn.mjs"
import { send, usable } from "./channels.mjs"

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
// Claude Code's own session titles (its side request asks the model to name
// the conversation): base -> { text, at }
const titles = new Map()
// a title that replied before its session's first turn reached the hooks:
// base -> { text, prev, at }, published right after the next turn's start
const pendingTitles = new Map()
// the last finished top-level turn per base: base -> { turn: snapshot, at },
// so a title replying after its turn ended still goes out under that turn
const endedTurns = new Map()
// last sign-in push by provider, account and state, for its cooldown
const accountSentAt = new Map()
const MAX_TURNS = 500
const STALE = 24 * 3600 * 1000
// a conversation unseen this long no longer makes a new one nested: the agent
// was quit mid-tool, or its reply was dropped
const ACTIVE = 15 * 60 * 1000
// a background agent may run long with no word from its parent
const BACKGROUND = 2 * 3600 * 1000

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
  // them Claude Code's session title, which is generated from them
  screen: { enabled: false, server: "", topic: "", token: "", heartbeatSeconds: 60, showQuery: true, showInputs: true, format: "json" },
}

const words = {
  en: {
    done: "done", failed: "failed", took: "took", model: "Model", agent: "Agent", h: "h", min: "min", s: "s",
    via: "From", thinking: "thinking", running: "running", waiting: "waiting for background agents", background: "background agents", tool: "Tool",
    sessionTitle: "Session title", previousTitle: "Previous title",
    signedOut: (p, a) => `${p} account ${a} signed out`,
    ending: (p, a, d) => `${p} account ${a}: sign-in ends in ${d} day${d === 1 ? "" : "s"}`,
    signInAgain: "Sign in again in magpie.",
  },
  zh: {
    done: "完成", failed: "失败", took: "用时", model: "模型", agent: "Agent", h: "小时", min: "分钟", s: "秒",
    via: "来源", thinking: "继续思考", running: "运行中", waiting: "等待后台代理", background: "后台代理", tool: "工具",
    sessionTitle: "会话标题", previousTitle: "原会话标题",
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
const projectOf = (turn) => turn.cwd ? turn.cwd.replace(/[\\/]+$/, "").split(/[\\/]/).pop() : ""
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
  for (const [k, v] of titles) if (t - v.at > STALE) titles.delete(k)
  for (const [k, v] of pendingTitles) if (t - v.at > STALE) pendingTitles.delete(k)
  for (const [k, v] of endedTurns) if (t - v.at > STALE) endedTurns.delete(k)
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
    // Claude Code's session title: a side request without tools. It opens no
    // turn; onResponse publishes the title it gets back (a title request
    // normally carries the session id, but not the work folder, so its base
    // may be the session alone — or nothing, matched by titleTurn)
    if (screen && o.screen.showQuery && ctx?.kind !== "subagent" && titleAsk(body, ctx?.protocol)) {
      if (ctx.state) ctx.state.notify = {
        title: { base, agent, model: ctx.model ?? body?.model ?? "", via: viaOf(ctx), session: typeof ctx.session === "string" ? ctx.session : "" },
      }
      return undefined
    }
    if (!base) return undefined
    const first = firstWords(body, ctx?.protocol)
    const key = first ? `${base}#${hash(first)}` : latest.get(base) ?? `${base}#`
    const t = now()
    if (compacting(body, ctx?.protocol)) {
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
    if (progressSummary(body, ctx?.protocol)) return undefined
    // a session recap (the away summary or /recap): not the user's words
    if (recap(body, ctx?.protocol)) return undefined
    if (!hasTools(body, ctx.protocol)) return undefined
    let turn = turns.get(key)
    const resumed = !turn && continued(body, ctx.protocol)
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
    } else if (turn && !resumed && opensTurn(body, ctx.protocol) && !turn.nested) {
      turn.start = t // a new message from the user starts the turn over
      restarted = true
      // an agent whose report was interim may never notify again (a dev
      // server): the user has seen the report and moved on, so it holds no
      // later turn
      for (const [k, v] of turn.background) if (v.interim) turn.background.delete(k)
    } else if (!turn) {
      const nested = subagent(body, ctx.protocol) || parentActive(base, t)
      turn = {
        key, base, start: t, seen: t, agent, model: ctx.model ?? body?.model ?? "", cwd: ctx.cwd ?? "", via: viaOf(ctx), query: "",
        session: typeof ctx.session === "string" ? ctx.session : "", id: hash(`${key}|${t}`), seq: 0,
        busy: 0, waiting: false, nested, failed: null, background: new Map(), compactedAt: 0, lastTool: null, heartbeat: null, paused: false,
      }
      turns.set(key, turn)
      if (!nested) { latest.set(base, key); opened = true }
      prune(t)
    }
    const bg = background(body, ctx.protocol)
    if (restarted || bg.launched.length || bg.stopped.length || bg.interim.length) turn.paused = false
    for (const id of bg.launched) {
      const agent = bg.agents[id] ?? ""
      // an agent runs once at a time: a SendMessage that resumes it replaces
      // the calls it was out under before, so their late notifications match
      // nothing and can't end the resumed run
      if (agent) for (const [k, v] of turn.background) if (k !== id && v.agent === agent) turn.background.delete(k)
      turn.background.set(id, { agent, interim: false })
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
  } catch {}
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
    const o = options(ctx.options)
    const screen = screenChannel(o)
    const failed = ctx.success === false
    const end = failed ? { done: true, text: "" } : ending(reply, ctx.protocol)
    if (!end.done) {
      turn.waiting = true
      if (screen && !turn.nested && !failed) {
        const calls = toolCalls(reply, ctx.protocol)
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
      if (screen && !turn.nested && !turn.paused) {
        turn.paused = true
        screenWaiting(o, screen, turn)
      }
      return
    }
    if (turn.nested || (failed && !o.errors)) { forget(key); return }
    const model = ctx.model ?? turn.model
    if (!failed) {
      forget(key)
      const snap = { ...turn, model }
      const t = now()
      notify(key, snap, t, true, end.text, o)
      screenEnd(o, screen, snap, t, true, end.text)
      rememberEnded(snap)
      return
    }
    // agents retry 429s and 5xx on their own, and Esc arrives as a failure
    // too: hold the push, and drop it if the conversation goes on
    const at = now()
    stopBeat(turn)
    const timer = later(() => {
      if (turns.get(turn.key) !== turn || turn.failed?.timer !== timer) return
      turns.delete(turn.key)
      const snap = { ...turn, model }
      notify(turn.key, snap, at, false, "", o)
      screenEnd(o, screen, snap, at, false, "")
      rememberEnded(snap)
    }, o.failureHoldSeconds * 1000)
    turn.failed = { at, timer }
  } catch {}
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
    dispatch(o, signInMessage(ev, o))
  } catch {}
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

function dispatch(o, m, channels = o.channels) {
  const job = Promise.all(channels.map((c) => send(c, m)))
    .catch(() => {})
    .finally(() => pending.delete(job))
  pending.add(job)
}

function notify(key, turn, t, ok, text, o) {
  const ms = t - turn.start
  if (ms < o.minMinutes * 60_000) return
  if (now() - (sentAt.get(key) ?? -Infinity) < o.cooldownSeconds * 1000) return
  sentAt.set(key, now())
  const m = message(turn, ms, ok, text, o)
  dispatch(o, m)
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
function sendScreen(o, ch, turn, kind, title, body, fields, priority, tags) {
  turn.seq = (turn.seq ?? 0) + 1
  // once Claude Code has named the session, every event of it says so
  const known = titles.get(turn.base)?.text
  const event = {
    v: 1, kind, seq: turn.seq, time: now(), turn: turn.id ?? "",
    agent: turn.agent, agentName: agentLabel(turn.agent), model: turn.model,
    project: projectOf(turn), cwd: turn.cwd ?? "", via: turn.via ?? [], session: turn.session ?? "",
    ...(known ? { sessionTitle: known } : {}),
    ...fields,
  }
  const ok = kind !== "failed"
  if (o.screen.format === "json") {
    const payload = { ...event, title, text: body }
    dispatch(o, { title, body: JSON.stringify(payload), ok, priority, tags, event: payload }, [ch])
  } else {
    dispatch(o, { title, body, ok, priority, tags, event }, [ch])
  }
}

function screenStart(o, ch, turn, restarted) {
  const w = words[o.lang]
  const project = projectOf(turn)
  const lines = []
  if (turn.model) lines.push(`${w.model}: ${turn.model}`)
  if (turn.via?.length) lines.push(`${w.via}: ${turn.via.join(" → ")}`)
  const st = titles.get(turn.base)?.text
  if (st) lines.push(`${w.sessionTitle}: ${st}`)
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
// request without tools (titleAsk); its reply is the title. The screen
// publishes it once (kind "title") when it is new or changed, and every
// later event of that session carries it as sessionTitle. A title belongs
// to the session, not to a turn: it may reply mid-turn, after the turn
// ended, or before the session's first turn reached the hooks.
// claude 2.1.358 asks the model for JSON ({"title":"…"}, sometimes fenced);
// earlier versions get a plain line. The title is taken from either.
function titleFromJson(text) {
  let t = text.trim()
  const fence = t.match(/^```[\w-]*\s*([\s\S]*?)\s*```$/)
  if (fence) t = fence[1].trim()
  if (!t.startsWith("{") || !t.endsWith("}")) {
    // a word or two around the object (a preamble, a trailing note)
    const m = t.match(/\{[\s\S]*\}/)
    if (!m) return null
    t = m[0]
  }
  try {
    const j = JSON.parse(t)
    if (typeof j?.title === "string") return j.title
  } catch {}
  return null
}

function cleanTitle(raw) {
  const text = String(raw ?? "").replace(/\r/g, "").trim()
  const j = titleFromJson(text)
  const s = j !== null ? j : (text.split("\n").map((l) => l.trim()).find(Boolean) ?? "")
  let out = s.replace(/\s+/g, " ")
  // the wrapping quotes, backticks or emphasis a model often puts around it
  for (let i = 0; i < 3; i++) {
    const m = out.match(/^(["'`“”‘’「」『』]+)([\s\S]*?)(["'`“”‘’「」『』]+)$/)
    if (!m || !m[2].trim()) break
    out = m[2].trim()
  }
  out = out.replace(/^\*\*([\s\S]*)\*\*$/, "$1").trim()
  out = out.replace(/^(?:session\s+)?title\s*[:：]\s*/i, "").trim()
  return oneLine(out, 120)
}

// the turn a title reply goes out under: the session's live top-level turn,
// else the last turn of it that ended, else none (the title waits for the
// next start). A title request carries no work folder; without a session id
// it joins the one recent top-level turn of its agent that is mid-request.
function titleTurn(info, t) {
  if (info.base) {
    let live = null
    for (const v of turns.values()) if (!v.nested && v.base === info.base && (!live || v.seen > live.seen)) live = v
    if (live) return { base: info.base, turn: live }
    const ended = endedTurns.get(info.base)
    if (ended) return { base: info.base, turn: ended.turn }
    return { base: info.base }
  }
  const via = (v) => Array.isArray(v) ? v : []
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
  const c = [...turns.values()].filter((v) => !v.nested && v.agent === info.agent && same(via(v.via), via(info.via)) && t - v.seen < ACTIVE && v.busy > 0)
  return c.length === 1 ? { base: c[0].base, turn: c[0] } : { base: "" }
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
  const p = pendingTitles.get(turn.base)
  if (!p) return
  pendingTitles.delete(turn.base)
  if (!o.screen.showQuery || titles.get(turn.base)?.text !== p.text) return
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
  const base = found.base
  if (!base) return
  const prev = titles.get(base)?.text ?? ""
  if (prev === text) return // asked again, same title: nothing new to say
  titles.delete(base)
  titles.set(base, { text, at: t })
  while (titles.size > MAX_TURNS) titles.delete(titles.keys().next().value)
  pendingTitles.delete(base)
  if (found.turn) { screenTitle(o, ch, found.turn, text, prev); return }
  pendingTitles.set(base, { text, prev, at: t })
  while (pendingTitles.size > MAX_TURNS) pendingTitles.delete(pendingTitles.keys().next().value)
}

// the turn just ended: a title replying later goes out under its id and seq
function rememberEnded(snap) {
  if (!snap?.base || snap.nested) return
  endedTurns.delete(snap.base)
  endedTurns.set(snap.base, { turn: snap, at: now() })
  while (endedTurns.size > MAX_TURNS) endedTurns.delete(endedTurns.keys().next().value)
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
      screenHeartbeat(o, ch, turn, now())
      arm()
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
  const lines = [`${w.took} ${duration(ms, w)}`]
  if (turn.model) lines.push(`${w.model}: ${turn.model}`)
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
    event: { kind: ok ? "done" : "failed", agent: turn.agent, model: turn.model, project, seconds: Math.round(ms / 1000) },
  }
}

// for tests: forget every turn, pin the clock and the timers, and wait for
// sends in flight
export function reset(clock, timers) {
  for (const k of [...turns.keys()]) forget(k)
  latest.clear(); sentAt.clear(); accountSentAt.clear(); titles.clear(); pendingTitles.clear(); endedTurns.clear(); pending = new Set()
  now = clock ?? (() => Date.now())
  later = timers?.later ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t })
  cancel = timers?.cancel ?? ((t) => clearTimeout(t))
}
export const settled = () => Promise.all([...pending])
