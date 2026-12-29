// Claude Code interrupts (Esc) as the gateway alone sees them: the interrupt
// note in the first request after Esc. No client files are read. Runs the
// hooks as the gateway calls them, with fetch faked and the clock and timers
// driven by hand.
import { afterEach, beforeEach, expect, test } from "bun:test"
import { onRequest, onResponse, reset, settled, options, interruptedMessage } from "./notify.hooks.mjs"
import { noteKind, interruptNote } from "./interrupts.mjs"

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
// the request Claude Code sends after Esc during a tool run, once the user
// types again: tool result, interrupt note and new words in one user message
const afterToolEsc = { model: "m", tools, messages: [...aResult.messages.slice(0, -1), { role: "user", content: [
  { type: "tool_result", tool_use_id: "t1", content: "interrupted" },
  { type: "text", text: "[Request interrupted by user for tool use]" },
  { type: "text", text: "do something else" },
] }] }
// the request Claude Code sends after Esc while the model answered, once the
// user types again: the interrupt note and new words follow the tool result
const afterReplyEsc = { model: "m", tools, messages: [...aResult.messages, { role: "user", content: [
  { type: "text", text: "[Request interrupted by user]" },
  { type: "text", text: "try again" },
] }] }

test("interrupt notes: Claude Code's own wording in a request body", () => {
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
  // a front end tag ahead of the note (the ACP bridge) must not hide it
  const acp = '<acp tokens="12" type="text">m00001</acp>\n'
  expect(noteKind(`${acp}[Request interrupted by user]`)).toBe("reply")
  expect(noteKind(`${acp}[Request interrupted by user for tool use]`)).toBe("tool")
  expect(interruptNote({ messages: [{ role: "user", content: [{ type: "text", text: `${acp}[Request interrupted by user for tool use]` }, { type: "text", text: "next" }] }] }, "anthropic")).toBe("tool")
})

test("an ACP-tagged interrupt note still closes the old turn", async () => {
  const opts = screenOpts()
  await exchange("anthropic", aUser, aToolUse, { session: "sess-1", options: opts })
  minutes(4)
  const tagged = { ...afterToolEsc, messages: afterToolEsc.messages.slice(0, -1).concat({ role: "user", content: [
    { type: "tool_result", tool_use_id: "t1", content: "interrupted" },
    { type: "text", text: '<acp tokens="12" type="text">m00001</acp>\n[Request interrupted by user for tool use]' },
    { type: "text", text: "do something else" },
  ] }) }
  await exchange("anthropic", tagged, aFinal, { session: "sess-1", options: opts })
  const p = pushes()
  expect(p).toHaveLength(1)
  expect(p[0].title).toBe("⏹ Claude Code interrupted · magpie-plugins")
  expect(screens().find((e) => e.kind === "failed")).toMatchObject({ interrupted: true, by: "tool" })
})

test("Esc during a tool run: the next request closes the old turn as ⏹ interrupted and opens a fresh one", async () => {
  const opts = screenOpts()
  await exchange("anthropic", aUser, aToolUse, { session: "sess-1", options: opts })
  minutes(4)
  const c = ctx("anthropic", { session: "sess-1", options: opts })
  onRequest(afterToolEsc, c)
  await settled()
  const p = pushes()
  expect(p).toHaveLength(1)
  expect(p[0].title).toBe("⏹ Claude Code interrupted · magpie-plugins")
  expect(p[0].message).toContain("took 4 min")
  expect(p[0].tags).toEqual(["warning"])
  const evs = screens()
  const end = evs.find((e) => e.kind === "failed")
  expect(end).toMatchObject({ interrupted: true, by: "tool", ok: false, elapsedMs: 4 * 60_000 })
  const start = evs.at(-1)
  expect(start.kind).toBe("start")
  expect(start.turn).not.toBe(end.turn)
  expect(start.restarted).toBeUndefined()
  onResponse(aFinal, c)
  await settled()
  expect(pushes()).toHaveLength(1)
})

test("Esc while the model answers: the next request closes the turn before the failure hold fires", async () => {
  const opts = screenOpts()
  await exchange("anthropic", aUser, aToolUse, { session: "sess-1", options: opts })
  minutes(4)
  const c1 = ctx("anthropic", { session: "sess-1", options: opts })
  onRequest(aResult, c1)
  onResponse(null, { ...c1, success: false })
  await settled()
  // the failure is held; before it fires the user types again after Esc
  minutes(1)
  const c2 = ctx("anthropic", { session: "sess-1", options: opts })
  onRequest(afterReplyEsc, c2)
  await settled()
  expect(pushes()).toHaveLength(1)
  expect(pushes()[0].title).toBe("⏹ Claude Code interrupted · magpie-plugins")
  expect(pushes()[0].message).toContain("took 5 min")
  expect(screens().find((e) => e.interrupted)).toMatchObject({ kind: "failed", interrupted: true, by: "reply" })
  await wait(120_000)
  expect(pushes()).toHaveLength(1)
  expect(pushes().some((x) => x.title.startsWith("❌"))).toBe(false)
  onResponse(aFinal, c2)
  await settled()
})

test("the interrupt note closes an open turn once, and the next request opens fresh", async () => {
  const opts = screenOpts()
  await exchange("anthropic", aUser, aToolUse, { session: "sess-1", options: opts })
  minutes(4)
  const c = ctx("anthropic", { session: "sess-1", options: opts })
  onRequest(afterToolEsc, c)
  onResponse(aToolUse, c)
  await settled()
  expect(pushes()).toHaveLength(1)
  const oldTurn = screens().find((e) => e.interrupted).turn
  const starts = screens().filter((e) => e.kind === "start")
  expect(starts.at(-1).turn).not.toBe(oldTurn)
})

test("interrupts off: the note neither closes the old turn nor pushes", async () => {
  const opts = screenOpts({ interrupts: false })
  await exchange("anthropic", aUser, aToolUse, { session: "sess-1", options: opts })
  minutes(4)
  const c = ctx("anthropic", { session: "sess-1", options: opts })
  onRequest(afterToolEsc, c)
  await settled()
  expect(pushes()).toHaveLength(0)
  expect(screens().some((e) => e.interrupted)).toBe(false)
})

test("a short interrupted turn sends the screen event without a push", async () => {
  const opts = screenOpts()
  await exchange("anthropic", aUser, aToolUse, { session: "sess-1", options: opts })
  await wait(10_000)
  const c = ctx("anthropic", { session: "sess-1", options: opts })
  onRequest(afterToolEsc, c)
  await settled()
  expect(pushes()).toHaveLength(0)
  expect(screens().find((e) => e.interrupted)).toMatchObject({ kind: "failed", interrupted: true, by: "tool" })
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
