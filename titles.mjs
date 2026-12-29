// Claude Code's session title. The side request (turn.mjs titleAsk) asks the
// model to name the conversation; its reply is the title — claude 2.1.358 asks
// for JSON ({"title":"…"}, sometimes fenced), earlier versions get a plain
// line; cleanTitle reads either. A title belongs to the session, not to a
// turn, so the hooks keep it per session in a small bounded book:
//   - the session's current title, carried by every later event
//   - a title that replied before the session's first turn reached the hooks,
//     published right after that turn's start
//   - the last top-level turn that ended in the session, so a title replying
//     after the turn ended still goes out under its id and seq

const TITLE_MAX = 120

// the JSON object claude 2.1.358 asks for: plain, fenced, or with a word or
// two around it (a preamble, a trailing note)
function titleFromJson(text) {
  let t = text.trim()
  const fence = t.match(/^```[\w-]*\s*([\s\S]*?)\s*```$/)
  if (fence) t = fence[1].trim()
  if (!t.startsWith("{") || !t.endsWith("}")) {
    const m = t.match(/\{[\s\S]*\}/)
    if (!m) return null
    t = m[0]
  }
  try {
    const j = JSON.parse(t)
    if (typeof j?.title === "string") return j.title
    // Claude Code 2.1.358's kebab-case session name (session-name-01.json)
    if (typeof j?.name === "string") return j.name
  } catch {}
  return null
}

// cleanTitle: the title out of the model's reply, on one line and cut to
// TITLE_MAX characters (… at the end); "" when the reply says nothing.
export function cleanTitle(raw) {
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
  out = out.replace(/\s+/g, " ").trim()
  return out.length > TITLE_MAX ? `${out.slice(0, TITLE_MAX - 1)}…` : out
}

// createTitleBook: the hooks' per-session title memory. Each table keeps at
// most `limit` entries (the oldest goes) and drops entries untouched for
// `stale` ms; clear() forgets everything.
export function createTitleBook({ limit = 500, stale = 24 * 3600 * 1000 } = {}) {
  const titles = new Map()    // base -> { text, at }
  const sessions = new Map()  // session id -> { text, at }
  const pending = new Map()   // base or s:<session> -> { text, prev, at }
  const ended = new Map()     // base -> { turn, at }
  const keep = (map, key, value) => {
    map.delete(key)
    map.set(key, value)
    while (map.size > limit) map.delete(map.keys().next().value)
  }
  const sessionKey = (session) => session ? `s:${session}` : ""
  const title = (base, session) => titles.get(base)?.text || (session ? sessions.get(session)?.text : "") || ""
  return {
    // the session's latest title; "" before its first. The title is looked up
    // by its base, then by the session id: an adapter may open the first turn
    // without a session id (base agent+folder) and send it on later requests,
    // or a title request and its turn may disagree about which they carry.
    title,
    // record a new title; answers the previous one, or null when the title
    // is the one already known (nothing new to publish)
    remember(base, text, at, session = "") {
      const prev = title(base, session)
      if (prev === text) return null
      if (base) keep(titles, base, { text, at })
      if (session) keep(sessions, session, { text, at })
      if (base) pending.delete(base)
      if (session) pending.delete(sessionKey(session))
      return prev
    },
    // hold a title that has no turn to go out under yet, for the next start
    defer(base, text, prev, at, session = "") {
      const value = { text, prev, at }
      if (base) keep(pending, base, value)
      if (session) keep(pending, sessionKey(session), value)
    },
    // the held title, if any; taken once
    takePending(base, session = "") {
      const sk = sessionKey(session)
      const p = (sk ? pending.get(sk) : undefined) ?? pending.get(base)
      if (p) for (const [k, v] of pending) if (v === p) pending.delete(k)
      return p
    },
    // the last top-level turn that ended in the session
    rememberEnded(snap, at) {
      if (snap?.base && !snap.nested) keep(ended, snap.base, { turn: snap, at })
    },
    endedTurn: (base) => ended.get(base)?.turn,
    // the newest ended turn of a session under any base (a request that
    // carried the session id after the turn had been keyed by agent+folder)
    endedBySession(session) {
      if (!session) return undefined
      let best
      for (const { turn } of ended.values()) {
        if (turn?.session === session && (!best || (turn.seen ?? 0) > (best.seen ?? 0))) best = turn
      }
      return best
    },
    // drop entries untouched for `stale` ms
    prune(t) {
      for (const m of [titles, sessions, pending, ended]) for (const [k, v] of m) if (t - v.at > stale) m.delete(k)
    },
    clear() { titles.clear(); sessions.clear(); pending.clear(); ended.clear() },
  }
}
