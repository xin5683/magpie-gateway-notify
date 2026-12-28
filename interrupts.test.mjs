// Claude Code interrupts (Esc): the transcript watcher and the interrupt note
// in the request that follows. Runs the hooks as the gateway calls them, with
// fetch faked and the clock and timers driven by hand.
import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { onRequest, onResponse, reset, settled, options, interruptedMessage } from "./notify.hooks.mjs"
import { noteKind, interruptNote, interruptInLine, transcriptPath } from "./interrupts.mjs"

const realFetch = globalThis.fetch
let calls = []
let clock = 1_000_000
let timers = []
const fakeTimers = {
  later: (fn, ms) => { const t = { at: clock + ms, fn }; timers.push(t); return t },
  cancel: (t) => { timers = timers.filter((x) => x !== t) },
}
async function wait(ms) {
  clock += ms
  for (const t of timers.filter((x) => x.at <= clock)) { timers = timers.filter((x) => x !== t); t.fn() }
  await settled()
}
beforeEach(() => {
  calls = []
  clock = 1_000_000
  timers = []
  reset(() => clock, fakeTimers)
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: init.body })
    return Response.json({ ok: true })
  }
})
afterEach(() => { globalThis.fetch = realFetch })

const ntfy = { type: "ntfy", topic: "t-123" }
const SESSION = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
const tools = [{ name: "Bash", input_schema: { type: "object" } }]
const aUser = { model: "m", tools, messages: [{ role: "user", content: "fix the test" }] }
const aToolUse = { type: "message", role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] }
const aResult = { model: "m", tools, messages: [...aUser.messages, { role: "assistant", content: aToolUse.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] }] }
const aFinal = { type: "message", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "All tests pass now." }] }
const ctx = (protocol, extra = {}) => ({
  protocol, agent: "claude", session: "sess-1", cwd: "/home/ted/code/magpie-plugins", origin: "local",
  model: "claude-opus", state: {}, ...extra,
  options: { channels: [ntfy], ...(extra.options ?? {}) },
})
const minutes = (n) => { clock += n * 60_000 }
async function exchange(protocol, body, reply, extra = {}) {
  const c = ctx(protocol, extra)
  onRequest(body, c)
  onResponse(reply, c)
  await settled()
  return c
}
const screenOpts = (extra = {}) => ({ screen: { enabled: true, server: "https://ntfy.example", topic: "scr-1", heartbeatSeconds: 0 }, ...extra })
const pushes = () => calls.filter((c) => c.url === "https://ntfy.sh").map((c) => JSON.parse(c.body))
const screens = () => calls.filter((c) => c.url === "https://ntfy.example").map((c) => JSON.parse(JSON.parse(c.body).message))
const line = (text) => JSON.stringify({ type: "user", isSidechain: false, message: { role: "user", content: [{ type: "text", text }] } }) + "\n"
const withTranscript = (session = SESSION) => {
  const dir = mkdtempSync(join(tmpdir(), "notify-int-"))
  mkdirSync(join(dir, "projects", "-tmp-proj"), { recursive: true })
  const file = join(dir, "projects", "-tmp-proj", `${session}.jsonl`)
  writeFileSync(file, "")
  const prev = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = dir
  return {
    file,
    restore() {
      if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = prev
      rmSync(dir, { recursive: true, force: true })
    },
  }
}
// the request Claude Code sends after Esc during a tool run, once the user
// types again: tool result, interrupt note and new words in one user message
const afterToolEsc = { model: "m", tools, messages: [...aResult.messages.slice(0, -1), { role: "user", content: [
  { type: "tool_result", tool_use_id: "t1", content: "interrupted" },
  { type: "text", text: "[Request interrupted by user for tool use]" },
  { type: "text", text: "do something else" },
] }] }

test("interrupt notes: Claude Code's own wording in a request body and in a transcript line", () => {
  expect(noteKind("[Request interrupted by user]")).toBe("reply")
  expect(noteKind("  [Request interrupted by user for tool use]")).toBe("tool")
  expect(noteKind("hello")).toBe("")
  expect(noteKind(undefined)).toBe("")
  const toolBody = { messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "x" }, { role: "user", content: [
    { type: "tool_result", tool_use_id: "t1", content: "ok" },
    { type: "text", text: "[Request interrupted by user for tool use]" },
    { type: "text", text: "do something else" },
  ] }] }
  expect(interruptNote(toolBody, "anthropic")).toBe("tool")
  const replyBody = { messages: [{ role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }, { type: "text", text: "next" }] }] }
  expect(interruptNote(replyBody, "anthropic")).toBe("reply")
  expect(interruptNote(aUser, "anthropic")).toBe("")
  expect(interruptNote(toolBody, "responses")).toBe("")
  const quoted = { messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "[Request interrupted by user]" }] }] }
  expect(interruptNote(quoted, "anthropic")).toBe("")
  expect(interruptInLine(line("[Request interrupted by user for tool use]"))).toBe("tool")
  expect(interruptInLine(line("[Request interrupted by user]"))).toBe("reply")
  expect(interruptInLine(JSON.stringify({ type: "user", isSidechain: true, message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } }))).toBe("")
  expect(interruptInLine(JSON.stringify({ type: "user", isMeta: true, message: { role: "user", content: "[Request interrupted by user]" } }))).toBe("")
  expect(interruptInLine(JSON.stringify({ type: "assistant", message: { content: "[Request interrupted by user]" } }))).toBe("")
  expect(interruptInLine("not json [Request interrupted by user]")).toBe("")
  expect(interruptInLine("")).toBe("")
})

test("transcriptPath finds a session file in any project folder and rejects unsafe ids", () => {
  const t = withTranscript()
  try {
    expect(transcriptPath(SESSION)).toBe(t.file)
    expect(transcriptPath("../" + SESSION)).toBe("")
    expect(transcriptPath("no-such-session")).toBe("")
  } finally { t.restore() }
})

test("Esc during a tool run closes the turn from the transcript: ⏹ push and a failed/interrupted screen event", async () => {
  const t = withTranscript()
  try {
    appendFileSync(t.file, line("[Request interrupted by user]")) // before this turn: ignored
    const opts = screenOpts()
    await exchange("anthropic", aUser, aToolUse, { session: SESSION, options: opts })
    const before = screens().length // start and tool
    minutes(4)
    appendFileSync(t.file, line("[Request interrupted by user for tool use]"))
    await wait(500)
    const p = pushes()
    expect(p).toHaveLength(1)
    expect(p[0].title).toBe("⏹ Claude Code interrupted · magpie-plugins")
    expect(p[0].message).toContain("took 4 min")
    expect(p[0].tags).toEqual(["warning"])
    const ev = screens().at(-1)
    expect(ev.kind).toBe("failed")
    expect(ev.interrupted).toBe(true)
    expect(ev.by).toBe("tool")
    expect(ev.ok).toBe(false)
    expect(ev.title).toBe("⏹ Claude Code interrupted · magpie-plugins")
    expect(ev.elapsedMs).toBe(4 * 60_000 + 500)
    await wait(120_000)
    expect(pushes()).toHaveLength(1)
    expect(screens()).toHaveLength(before + 1)
  } finally { t.restore() }
})

test("Esc while the model answers beats the failure hold: one ⏹ push, no ❌ after failureHoldSeconds", async () => {
  const t = withTranscript()
  try {
    const opts = screenOpts()
    await exchange("anthropic", aUser, aToolUse, { session: SESSION, options: opts })
    minutes(4)
    const c = ctx("anthropic", { session: SESSION, options: opts })
    onRequest(aResult, c)
    minutes(1)
    onResponse(null, { ...c, success: false })
    appendFileSync(t.file, line("[Request interrupted by user]"))
    await wait(500)
    expect(pushes()).toHaveLength(1)
    expect(pushes()[0].title).toBe("⏹ Claude Code interrupted · magpie-plugins")
    expect(pushes()[0].message).toContain("took 5 min")
    expect(screens().at(-1)).toMatchObject({ interrupted: true, by: "reply" })
    await wait(120_000)
    expect(pushes()).toHaveLength(1)
    expect(pushes().some((x) => x.title.startsWith("❌"))).toBe(false)
  } finally { t.restore() }
})

test("no transcript to read: the interrupt note in the next request closes the old turn and opens a new one", async () => {
  const opts = screenOpts()
  const c0 = await exchange("anthropic", aUser, aToolUse, { session: "sess-1", options: opts })
  minutes(4)
  const c = ctx("anthropic", { session: "sess-1", options: opts })
  onRequest(afterToolEsc, c)
  await settled()
  const p = pushes()
  expect(p).toHaveLength(1)
  expect(p[0].title).toBe("⏹ Claude Code interrupted · magpie-plugins")
  expect(p[0].message).toContain("took 4 min")
  const evs = screens()
  const end = evs.find((e) => e.kind === "failed")
  expect(end).toMatchObject({ interrupted: true, by: "tool", ok: false })
  const start = evs.at(-1)
  expect(start.kind).toBe("start")
  expect(start.turn).not.toBe(end.turn)
  expect(start.restarted).toBeUndefined()
  onResponse(aFinal, c)
  await settled()
  expect(pushes()).toHaveLength(1)
  expect(c0).toBeTruthy()
})

test("the interrupt note closes an open turn once, and the next request opens fresh", async () => {
  const t = withTranscript()
  try {
    const opts = screenOpts()
    await exchange("anthropic", aUser, aToolUse, { session: SESSION, options: opts })
    minutes(4)
    appendFileSync(t.file, line("[Request interrupted by user for tool use]"))
    await wait(500)
    expect(pushes()).toHaveLength(1)
    const oldTurn = screens().at(-1).turn
    const c = ctx("anthropic", { session: SESSION, options: opts })
    onRequest(afterToolEsc, c)
    onResponse(aToolUse, c)
    await settled()
    expect(pushes()).toHaveLength(1)
    const starts = screens().filter((e) => e.kind === "start")
    expect(starts.at(-1).turn).not.toBe(oldTurn)
  } finally { t.restore() }
})

test("interrupts off: neither the transcript nor the note closes the turn", async () => {
  const t = withTranscript()
  try {
    const opts = screenOpts({ interrupts: false })
    await exchange("anthropic", aUser, aToolUse, { session: SESSION, options: opts })
    minutes(4)
    appendFileSync(t.file, line("[Request interrupted by user for tool use]"))
    await wait(2_000)
    expect(pushes()).toHaveLength(0)
    expect(screens().some((e) => e.interrupted)).toBe(false)
    const c = ctx("anthropic", { session: SESSION, options: opts })
    onRequest(afterToolEsc, c)
    await settled()
    expect(pushes()).toHaveLength(0)
    expect(screens().some((e) => e.interrupted)).toBe(false)
  } finally { t.restore() }
})

test("only Claude Code is watched, and a short interrupted turn sends the screen event without a push", async () => {
  const t = withTranscript()
  try {
    const opts = screenOpts()
    await exchange("anthropic", aUser, aToolUse, { session: SESSION, agent: "codex", options: opts })
    minutes(4)
    appendFileSync(t.file, line("[Request interrupted by user for tool use]"))
    await wait(2_000)
    expect(pushes()).toHaveLength(0)
    expect(screens().some((e) => e.interrupted)).toBe(false)
    await exchange("anthropic", aResult, aFinal, { session: SESSION, agent: "codex", options: opts }) // close it
    calls = []
    const aUser2 = { model: "m", tools, messages: [{ role: "user", content: "second task" }] }
    await exchange("anthropic", aUser2, aToolUse, { session: SESSION, options: opts })
    await wait(10_000)
    appendFileSync(t.file, line("[Request interrupted by user]"))
    await wait(500)
    expect(pushes()).toHaveLength(0)
    expect(screens().at(-1)).toMatchObject({ kind: "failed", interrupted: true, by: "reply" })
  } finally { t.restore() }
})

test("interruptedMessage: zh wording and usage line", () => {
  const o = options({ lang: "zh", channels: [ntfy] })
  const m = interruptedMessage({ agent: "claude", model: "m1", cwd: "/a/b", usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 } }, 65_000, o, "tool")
  expect(m.title).toBe("⏹ Claude Code 已中断 · b")
  expect(m.body).toContain("用时 1 分钟")
  expect(m.body).toContain("上下文: 15 tokens")
  expect(m.event).toMatchObject({ kind: "interrupted", by: "tool", seconds: 65 })
  expect(m.tag).toBe("warning")
})
