// The user stopping a Claude Code turn. The gateway sees two shapes of it,
// neither tells it who stopped the turn:
//   - Esc while the model answers: the client closes the connection, magpie
//     reports the request as failed (success: false) — the same as a 5xx.
//   - Esc while a tool runs (or between turns): magpie gets no request at
//     all until the user types again.
//
// Claude Code does leave a mark, though: the conversation's own transcript
// (~/.claude/projects/<folder>/<session>.jsonl) gets a user entry whose text
// is "[Request interrupted by user]" or "[Request interrupted by user for
// tool use]", written right when Esc is pressed. While a top-level Claude
// Code turn is open, the plugin watches the end of that file (appended bytes
// only); the next request after an Esc also carries the same note in its
// newest user message (magpie internal/gateway/affinity.go nextSaid), which
// covers the case where the transcript can't be read (remote magpie, a
// container without ~/.claude mounted).
import { readdirSync, statSync, openSync, readSync, closeSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

// Claude Code writes both notes after this prefix; the tool one adds
// " for tool use" inside the brackets.
export const NOTE = "[Request interrupted by user"

const isObj = (v) => v !== null && typeof v === "object"

// the note in one text part: "" when it isn't one, else "tool" or "reply"
export function noteKind(text) {
  if (typeof text !== "string") return ""
  const t = text.trimStart()
  if (!t.startsWith(NOTE)) return ""
  return t.includes("for tool use") ? "tool" : "reply"
}

// the note in a message content (a string or an array of parts); a
// tool_result's content is never the user's own text
function contentNote(c) {
  if (typeof c === "string") return noteKind(c)
  if (!Array.isArray(c)) return ""
  for (const p of c) {
    const k = typeof p === "string" ? noteKind(p) : isObj(p) && p.type !== "tool_result" && typeof p.text === "string" ? noteKind(p.text) : ""
    if (k) return k
  }
  return ""
}

// interruptNote: the newest user message(s) of a request carry Claude Code's
// interrupt note: what was interrupted, "tool" or "reply", else "". The note
// rides in the message that continues the conversation after Esc, beside the
// tool results and the user's new words (Claude Code, Anthropic Messages).
// Consecutive user messages are read back to the last assistant one.
export function interruptNote(body, protocol) {
  if (protocol !== "anthropic" || !isObj(body) || !Array.isArray(body.messages)) return ""
  // the note rides in the user message(s) right before the model's next
  // answer; stop at the last assistant message
  for (let i = body.messages.length - 1; i >= 0; i--) {
    const m = body.messages[i]
    if (!isObj(m) || m.role !== "user") break
    const k = contentNote(m.content)
    if (k) return k
  }
  return ""
}

// interruptInLine: one transcript line (JSONL) is Claude Code's own entry for
// an interrupt: {"type":"user","message":{"role":"user","content":[{"type":
// "text","text":"[Request interrupted by user…]"}}]}. Subagent transcripts
// mark isSidechain and are left out (the parent's file is watched). Returns
// "tool" / "reply" / "".
export function interruptInLine(line) {
  if (typeof line !== "string" || !line.includes(NOTE)) return ""
  let o
  try { o = JSON.parse(line) } catch { return "" }
  if (!isObj(o) || o.type !== "user" || o.isSidechain === true || o.isMeta === true) return ""
  const msg = isObj(o.message) ? o.message : null
  if (!msg || (msg.role != null && msg.role !== "user")) return ""
  return contentNote(msg.content)
}

// the Claude Code transcript of a session: <config>/projects/<folder>/<session>.jsonl.
// The folder name is Claude Code's own escaping of the working directory, so
// the file is found by session id across every folder.
export function transcriptPath(session, configDir) {
  if (typeof session !== "string" || !/^[A-Za-z0-9_-]+$/.test(session)) return ""
  const root = join(configDir || process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects")
  let dirs = []
  try { dirs = readdirSync(root, { withFileTypes: true }) } catch { return "" }
  for (const d of dirs) {
    if (!d.isDirectory()) continue
    const p = join(root, d.name, `${session}.jsonl`)
    try { if (statSync(p).isFile()) return p } catch {}
  }
  return ""
}

const POLL_MS = 500
// the transcript of a brand-new session may not be on disk at the first
// request yet: look again a few times before giving up on the turn
const LATE_LOOKS = [500, 1500, 4000]

// createWatcher: follows a session's transcript from its current end while a
// turn is open. onInterrupt("tool" | "reply") is called once, for the first
// interrupt entry appended after the watcher started. stop() ends it.
// Dependencies (later/cancel) are the hook's own, so tests drive it with the
// fake clock; configDir can point at another Claude Code data folder.
export function createWatcher({ session, configDir, later, cancel, onInterrupt, pollMs = POLL_MS }) {
  let stopped = false
  let timer = null
  let path = transcriptPath(session, configDir)
  let offset = 0
  let rest = ""
  let late = 0
  if (path) {
    // lines already in the file belong to before this turn opened
    try { offset = statSync(path).size } catch { path = "" }
  }

  const stop = () => {
    stopped = true
    if (timer) cancel(timer)
    timer = null
  }

  const arm = (ms) => {
    if (stopped) return
    timer = later(() => { timer = null; readNew() }, ms)
  }

  const readNew = () => {
    if (stopped) return
    try {
      if (!path) {
        path = transcriptPath(session, configDir)
        if (!path) {
          const ms = LATE_LOOKS[late++]
          if (ms != null) arm(ms); else stop()
          return
        }
        offset = 0
        rest = ""
      }
      let size
      try { size = statSync(path).size } catch { arm(pollMs); return }
      // a replaced or truncated file is read from its start again
      if (size < offset) { offset = 0; rest = "" }
      while (size > offset && !stopped) {
        const len = Math.min(size - offset, 4 * 1024 * 1024)
        const buf = Buffer.allocUnsafe(len)
        let fd = -1, n = 0
        try {
          fd = openSync(path, "r")
          n = readSync(fd, buf, 0, len, offset)
        } catch { break } finally { if (fd >= 0) try { closeSync(fd) } catch {} }
        if (n <= 0) break
        offset += n
        rest += buf.toString("utf8", 0, n)
        const lines = rest.split("\n")
        rest = lines.pop() ?? ""
        for (const line of lines) {
          const kind = interruptInLine(line)
          if (kind) { stop(); onInterrupt(kind); return }
        }
      }
    } catch {}
    arm(pollMs)
  }

  arm(pollMs)
  return { stop }
}
