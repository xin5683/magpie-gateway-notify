#!/usr/bin/env node
// The status screen's terminal viewer: subscribes to the ntfy topic the
// plugin publishes to (screen.topic) and prints each event as it arrives.
// No dependencies (Node 18+ or Bun); the ntfy web page and the phone app show
// the same topic.
//
//   node screen.mjs --server http://192.168.31.36:18080 --topic magpie-claude-status
//   node screen.mjs --server ... --topic ... --poll     # print what is there, then exit
//   node screen.mjs --server ... --topic ... --raw      # also print the ntfy JSON
//
// --server, --topic and --token default to $NTFY_SERVER, $NTFY_TOPIC and
// $NTFY_TOKEN; the server defaults to https://ntfy.sh.
import { pathToFileURL } from "node:url"

const DIM = "\x1b[2m", BOLD = "\x1b[1m", RESET = "\x1b[0m"
// ntfy priority: 1 min, 2 low, 3 default, 4 high, 5 urgent
const PRIORITY = { 1: { color: "\x1b[2m", mark: "·" }, 2: { color: "\x1b[36m", mark: "•" }, 3: { color: "", mark: "●" }, 4: { color: "\x1b[33m", mark: "▲" }, 5: { color: "\x1b[31m", mark: "‼" } }

export function parseArgs(argv, env = process.env) {
  const opts = {
    server: env.NTFY_SERVER || "https://ntfy.sh", topic: env.NTFY_TOPIC || "", token: env.NTFY_TOKEN || "",
    raw: false, poll: false, help: false, color: !env.NO_COLOR && !!process.stdout.isTTY,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const val = () => argv[++i] ?? ""
    if (a === "--server" || a === "-s") opts.server = val()
    else if (a === "--topic" || a === "-t") opts.topic = val()
    else if (a === "--token") opts.token = val()
    else if (a === "--raw") opts.raw = true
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

// one ntfy message as the terminal shows it: the time, a priority mark and
// the title, then the body indented under it. "" for anything that is not a
// message (ntfy's keepalive and open events).
export function formatMessage(m, opts = {}) {
  if (!m || typeof m !== "object") return ""
  const color = opts.color !== false
  const c = (code, s) => (color && code ? `${code}${s}${RESET}` : s)
  const out = []
  if (opts.raw) out.push(c(DIM, JSON.stringify(m)))
  if (m.event && m.event !== "message") return out.join("\n")
  const p = PRIORITY[Number(m.priority)] ?? PRIORITY[3]
  const title = m.title || (Array.isArray(m.tags) ? m.tags.map((t) => `:${t}:`).join(" ") : "") || m.id || ""
  out.push(`${c(DIM, `[${clockOf(m)}]`)} ${c(p.color, p.mark)} ${c(BOLD, title)}`)
  const body = typeof m.message === "string" ? m.message : ""
  for (const line of body.split(/\r?\n/)) out.push(line ? `${c(DIM, "  ")}${line}` : "")
  return out.join("\n")
}

const headersOf = (opts) => (opts.token ? { authorization: `Bearer ${opts.token}` } : {})
const urlOf = (opts, query = "") => `${opts.server}/${encodeURIComponent(opts.topic)}/json${query}`

// one-shot: everything the topic holds (ntfy's poll), printed in its order
export async function pollTopic(opts, write = (s) => process.stdout.write(s)) {
  const res = await fetch(urlOf(opts, "?poll=1&since=all"), { headers: headersOf(opts) })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`.trim())
  const text = await res.text()
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim()
    if (!s) continue
    let m
    try { m = JSON.parse(s) } catch { continue }
    const out = formatMessage(m, opts)
    if (out) write(`${out}\n`)
  }
}

// the live subscription (ntfy's JSON stream: one JSON object per line), with
// an exponential backoff from 1 s to 30 s when the connection drops
export async function followTopic(opts, write = (s) => process.stdout.write(s), log = (s) => console.error(s)) {
  let wait = 1000
  let current = null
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
          const out = formatMessage(m, opts)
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
    console.error("usage: node screen.mjs --server <url> --topic <topic> [--token <token>] [--poll] [--raw] [--no-color]")
    process.exit(opts.help ? 0 : 2)
  }
  if (opts.poll) return pollTopic(opts)
  return followTopic(opts)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(`[screen] ${e?.message ?? e}`); process.exit(1) })
}
