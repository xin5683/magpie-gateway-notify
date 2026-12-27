#!/usr/bin/env node
// The status screen's terminal viewer: subscribes to the ntfy topic the
// plugin publishes to (screen.topic) and prints each event as it arrives.
// No dependencies (Node 18+ or Bun); the ntfy web page and the phone app show
// the same topic.
//
//   node screen.mjs --server http://192.168.31.36:18080 --topic magpie-claude-status
//   node screen.mjs --server ... --topic ... --poll     # print what is there, then exit
//   node screen.mjs --server ... --topic ... --json     # one JSON object per message, for scripts
//   node screen.mjs --server ... --topic ... --raw      # also print the ntfy JSON envelope
//
// The plugin's screen.format "json" (the default) puts its event as JSON in
// each message; this viewer prints those as the same human lines (or, with
// --json, as {id, time, topic, title, priority, tags, event} lines). With
// "text" the message is the lines already. When several agent sessions run
// at once on the topic, each line is tagged [project#turn] so their events
// don't get mixed up.
//
// --server, --topic and --token default to $NTFY_SERVER, $NTFY_TOPIC and
// $NTFY_TOKEN; the server defaults to https://ntfy.sh.
import { pathToFileURL } from "node:url"

const DIM = "\x1b[2m", BOLD = "\x1b[1m", RESET = "\x1b[0m"
// ntfy priority: 1 min, 2 low, 3 default, 4 high, 5 urgent
const PRIORITY = { 1: { color: "\x1b[2m", mark: "·" }, 2: { color: "\x1b[36m", mark: "•" }, 3: { color: "", mark: "●" }, 4: { color: "\x1b[33m", mark: "▲" }, 5: { color: "\x1b[31m", mark: "‼" } }
// colors for the concurrent-turn tag, picked by the turn's id
const TURN_COLORS = ["\x1b[36m", "\x1b[35m", "\x1b[33m", "\x1b[32m", "\x1b[34m", "\x1b[31m"]
// a turn silent this long no longer counts as open (its end was lost: a
// plugin host restart, a dropped message)
const QUIET = 15 * 60 * 1000
function fnv(s) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return h >>> 0
}

export function parseArgs(argv, env = process.env) {
  const opts = {
    server: env.NTFY_SERVER || "https://ntfy.sh", topic: env.NTFY_TOPIC || "", token: env.NTFY_TOKEN || "",
    raw: false, json: false, poll: false, help: false, color: !env.NO_COLOR && !!process.stdout.isTTY,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const val = () => argv[++i] ?? ""
    if (a === "--server" || a === "-s") opts.server = val()
    else if (a === "--topic" || a === "-t") opts.topic = val()
    else if (a === "--token") opts.token = val()
    else if (a === "--raw") opts.raw = true
    else if (a === "--json") opts.json = true
    else if (a === "--poll") opts.poll = true
    else if (a === "--no-color") opts.color = false
    else if (a === "--color") opts.color = true
    else if (a === "--help" || a === "-h") opts.help = true
    else if (!a.startsWith("-") && !opts.topic) opts.topic = a
    else throw new Error(`unknown option: ${a}`)
  }
  opts.server = String(opts.server).replace(/\/+$/, "")
  opts.topic = String(opts.topic).trim()
  return opts
}

const pad = (n) => String(n).padStart(2, "0")
function clockOf(m) {
  const t = Number(m.time)
  const d = Number.isFinite(t) && t > 0 ? new Date(t * 1000) : new Date()
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

// the screen's structured event, when the message carries one (screen.format
// "json": the message is the event as JSON); null for a plain text message
export function parsePayload(m) {
  if (typeof m?.message !== "string" || !m.message.startsWith("{")) return null
  try {
    const p = JSON.parse(m.message)
    return p && typeof p === "object" && typeof p.kind === "string" ? p : null
  } catch {
    return null
  }
}

// one message as --json prints it: the ntfy envelope, with the structured
// event under "event" (or the plain text under "message")
export function jsonLine(m) {
  const p = parsePayload(m)
  const out = { id: m.id, time: m.time, topic: m.topic, title: m.title, priority: m.priority ?? 0, tags: m.tags ?? [] }
  if (p) out.event = p
  else out.message = m.message
  return JSON.stringify(out)
}

// one ntfy message as the terminal shows it: the time, a priority mark and
// the title, then the body indented under it (the event's "text" when the
// message is structured). With --json, one JSON object per message instead.
// "" for anything that is not a message (ntfy's keepalive and open events).
export function formatMessage(m, opts = {}) {
  if (!m || typeof m !== "object") return ""
  const color = opts.color !== false
  const c = (code, s) => (color && code ? `${code}${s}${RESET}` : s)
  const out = []
  if (opts.raw) out.push(c(DIM, JSON.stringify(m)))
  if (m.event && m.event !== "message") return out.join("\n")
  if (opts.json) { out.push(jsonLine(m)); return out.join("\n") }
  const p = parsePayload(m)
  const pr = PRIORITY[Number(m.priority)] ?? PRIORITY[3]
  const title = m.title || p?.title || (Array.isArray(m.tags) ? m.tags.map((t) => `:${t}:`).join(" ") : "") || m.id || ""
  const label = typeof opts.label === "string" ? opts.label : ""
  const tag = label ? `${c(TURN_COLORS[fnv(label) % TURN_COLORS.length], `[${label}]`)} ` : ""
  out.push(`${c(DIM, `[${clockOf(m)}]`)} ${c(pr.color, pr.mark)} ${tag}${c(BOLD, title)}`)
  const body = p ? (typeof p.text === "string" ? p.text : "") : (typeof m.message === "string" ? m.message : "")
  for (const line of body.split(/\r?\n/)) out.push(line ? `${c(DIM, "  ")}${line}` : "")
  return out.join("\n")
}

// the tag that tells concurrent turns apart: [project#turn] (the agent's
// name when there is no project)
const turnTag = (p) => `${p.project || p.agentName || ""}#${p.turn}`

// a stateful renderer for a stream of messages: it remembers which turns are
// open (a start seen, no done/failed yet) and, while more than one is open,
// tags each line with its turn, so interleaved events of several sessions
// stay apart. A single running turn renders exactly as formatMessage does.
export function createRenderer(opts = {}) {
  const open = new Map() // turn id -> time (ms) of its last event
  return (m) => {
    const p = parsePayload(m)
    if (!p || typeof p.turn !== "string" || !p.turn) return formatMessage(m, opts)
    const at = Number.isFinite(p.time) ? p.time : Date.now()
    for (const [id, t] of open) if (at - t > QUIET) open.delete(id)
    if (p.kind === "title") {
      // a session title names a conversation, not a step of a turn: it
      // never opens one, and is tagged only beside another open turn
      const isOpen = open.has(p.turn)
      if (isOpen) open.set(p.turn, at)
      const others = open.size - (isOpen ? 1 : 0)
      return formatMessage(m, { ...opts, label: others > 0 ? turnTag(p) : "" })
    }
    open.set(p.turn, at)
    const out = formatMessage(m, { ...opts, label: open.size > 1 ? turnTag(p) : "" })
    if (p.kind === "done" || p.kind === "failed") open.delete(p.turn)
    return out
  }
}

const headersOf = (opts) => (opts.token ? { authorization: `Bearer ${opts.token}` } : {})
const urlOf = (opts, query = "") => `${opts.server}/${encodeURIComponent(opts.topic)}/json${query}`

// one-shot: everything the topic holds (ntfy's poll), printed in its order
export async function pollTopic(opts, write = (s) => process.stdout.write(s)) {
  const res = await fetch(urlOf(opts, "?poll=1&since=all"), { headers: headersOf(opts) })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`.trim())
  const text = await res.text()
  const render = createRenderer(opts)
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim()
    if (!s) continue
    let m
    try { m = JSON.parse(s) } catch { continue }
    const out = render(m)
    if (out) write(`${out}\n`)
  }
}

// the live subscription (ntfy's JSON stream: one JSON object per line), with
// an exponential backoff from 1 s to 30 s when the connection drops
export async function followTopic(opts, write = (s) => process.stdout.write(s), log = (s) => console.error(s)) {
  let wait = 1000
  let current = null
  const render = createRenderer(opts)
  const onStop = () => { current?.abort(); process.exit(0) }
  process.once("SIGINT", onStop)
  process.once("SIGTERM", onStop)
  for (;;) {
    const ctrl = new AbortController()
    current = ctrl
    try {
      const res = await fetch(urlOf(opts), { headers: headersOf(opts), signal: ctrl.signal })
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} ${res.statusText}`.trim())
      wait = 1000
      log(`[screen] listening on ${opts.server}/${opts.topic}`)
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ""
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        let nl
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!line) continue
          let m
          try { m = JSON.parse(line) } catch { continue }
          const out = render(m)
          if (out) write(`${out}\n`)
        }
      }
      if (ctrl.signal.aborted) return
      log(`[screen] connection closed; reconnecting in ${Math.round(wait / 1000)} s`)
    } catch (e) {
      if (ctrl.signal.aborted) return
      log(`[screen] ${e?.message ?? e}; reconnecting in ${Math.round(wait / 1000)} s`)
    }
    await new Promise((r) => setTimeout(r, wait))
    wait = Math.min(wait * 2, 30_000)
  }
}

async function main() {
  let opts
  try { opts = parseArgs(process.argv.slice(2)) } catch (e) { console.error(`[screen] ${e?.message ?? e}`); process.exit(2) }
  if (opts.help || !opts.topic) {
    console.error("usage: node screen.mjs --server <url> --topic <topic> [--token <token>] [--poll] [--json] [--raw] [--no-color]")
    process.exit(opts.help ? 0 : 2)
  }
  if (opts.poll) return pollTopic(opts)
  return followTopic(opts)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(`[screen] ${e?.message ?? e}`); process.exit(1) })
}
