// A small in-memory log for troubleshooting, shared by the gateway hooks and
// the plugin's page service (both load this module in the same host process).
// Entries stay in memory only, are bounded, and never include channel URLs,
// tokens or reply text.
const LIMIT = 500
const entries = []
let seq = 0
let lastOkAt = 0
let lastErrorAt = 0
const count = { sent: 0, failed: 0, sending: 0 }

const clip = (s, n) => {
  const text = String(s ?? "")
  return text.length > n ? `${text.slice(0, n - 1)}…` : text
}

// strip secrets people put in webhooks, bot URLs and query strings
export function redact(text) {
  return String(text ?? "")
    .replace(/(https?:\/\/[^\s?#]+)[?#][^\s"'<>]*/gi, "$1?…")
    .replace(/(\/bot)[0-9A-Za-z_-]+:[A-Za-z0-9_-]+/g, "$1…")
    .replace(/(\/hook\/)[A-Za-z0-9_-]+/g, "$1…")
    .replace(/(\/send\/)[A-Za-z0-9_.-]+/g, "$1…")
    .replace(/(sctapi\.ftqq\.com\/|push\.ft07\.com\/send\/)[^/\s]+/gi, "$1…")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+\/-]+/g, "$1…")
    .replace(/((?:token|key|secret|sign|access_token)=)[^&\s"']+/gi, "$1…")
}

function clean(value, depth = 0) {
  if (value == null) return value
  if (typeof value === "string") return clip(redact(value), 200)
  if (typeof value === "number" || typeof value === "boolean") return value
  if (depth >= 2) return undefined
  if (Array.isArray(value)) {
    return value.slice(0, 12).map((v) => clean(v, depth + 1)).filter((v) => v !== undefined)
  }
  if (typeof value === "object") {
    const out = {}
    for (const k of Object.keys(value).slice(0, 16)) {
      if (/token|secret|password|authorization|webhook|^url$/i.test(k)) { out[k] = "…"; continue }
      const v = clean(value[k], depth + 1)
      if (v !== undefined) out[k] = v
    }
    return out
  }
  return undefined
}

export function log(level, area, message, data) {
  try {
    const entry = {
      n: ++seq,
      t: Date.now(),
      level: level === "error" || level === "warn" ? level : "info",
      area: clip(area || "plugin", 24),
      message: clip(redact(message), 400),
    }
    if (data && typeof data === "object") {
      const d = clean(data)
      if (d && Object.keys(d).length) entry.data = d
    }
    entries.push(entry)
    while (entries.length > LIMIT) entries.shift()
  } catch {}
}

export function errorText(e) {
  if (!e) return "unknown error"
  return clip(redact(e?.message ?? e), 300)
}

export function entriesSince(since = 0) {
  const n = Number(since) || 0
  return entries.filter((e) => e.n > n)
}

export function clearLogs() {
  entries.length = 0
  return seq
}

export function touchSend(ok) {
  if (ok) { count.sent++; lastOkAt = Date.now() }
  else { count.failed++; lastErrorAt = Date.now() }
}

export function sending(delta) {
  count.sending = Math.max(0, count.sending + delta)
}

export function stats() {
  return {
    seq,
    count: entries.length,
    limit: LIMIT,
    lastAt: entries.length ? entries[entries.length - 1].t : 0,
    lastOkAt,
    lastErrorAt,
    ...count,
  }
}
