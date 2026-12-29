import { afterLeadTags } from "./turn.mjs"

// The user stopping a Claude Code turn, as the gateway alone can see it.
//
// magpie only ever sees the requests and replies of a conversation, and
// Claude Code sends no request when Esc is pressed:
//   - Esc while the model answers: the client closes the connection, and
//     magpie reports the request as failed (success: false) — the same as an
//     upstream 5xx. The hook context carries no reason, so the gateway cannot
//     tell an interrupted reply from a failed one at that moment.
//   - Esc while a tool runs: magpie gets no request at all until the user
//     types again.
//
// Claude Code does leave a mark in the conversation itself: the next request
// it sends carries a user message with the text "[Request interrupted by
// user]" or "[Request interrupted by user for tool use]" (written beside the
// tool result and the user's new words; magpie reads it the same way in
// internal/gateway/affinity.go nextSaid). That is the one interrupt signal
// every gateway sees, local or remote, with no file from the client's
// machine. The turn is closed as interrupted when that request arrives.
export const NOTE = "[Request interrupted by user"

// the note in one text part: "" when it isn't one, else "tool" or "reply"
export function noteKind(text) {
  if (typeof text !== "string") return ""
  const t = afterLeadTags(text)
  if (!t.startsWith(NOTE)) return ""
  return t.includes("for tool use") ? "tool" : "reply"
}

// the note in a message content (a string or an array of parts); a
// tool_result's content is never the user's own text
function contentNote(c) {
  if (typeof c === "string") return noteKind(c)
  if (!Array.isArray(c)) return ""
  for (const p of c) {
    const k = typeof p === "string" ? noteKind(p) : p && typeof p === "object" && p.type !== "tool_result" && typeof p.text === "string" ? noteKind(p.text) : ""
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
  if (protocol !== "anthropic" || !body || typeof body !== "object" || !Array.isArray(body.messages)) return ""
  for (let i = body.messages.length - 1; i >= 0; i--) {
    const m = body.messages[i]
    if (!m || typeof m !== "object" || m.role !== "user") break
    const k = contentNote(m.content)
    if (k) return k
  }
  return ""
}
