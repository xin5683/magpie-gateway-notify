// Runs the hooks the way magpie's gateway calls them — onRequest as a
// request comes in, onResponse with the finished reply — against channels
// faked with fetch: no network, no account.
import { afterEach, beforeEach, expect, test } from "bun:test"
import { createHmac } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import { onRequest, onResponse, onSignIn, signInMessage, interruptedMessage, reset, settled, options, duration, message } from "./notify.hooks.mjs"
import { opensTurn, ending, hasTools, firstWords, compacting, continued, notificationOnly, background, subagent, progressSummary, recap, titleAsk, toolCalls, toolBrief, usageOf } from "./turn.mjs"
import { send, usable } from "./channels.mjs"
import { cleanTitle, createTitleBook } from "./titles.mjs"
import { parseArgs, formatMessage, parsePayload, jsonLine, createRenderer } from "./screen.mjs"
import { entriesSince, clearLogs } from "./logs.mjs"

const realFetch = globalThis.fetch
let calls = []
let answer = () => Response.json({ ok: true })
let clock = 1_000_000
let timers = [] // failure pushes held back: { at, fn }
const fakeTimers = {
  later: (fn, ms) => { const t = { at: clock + ms, fn }; timers.push(t); return t },
  cancel: (t) => { timers = timers.filter((x) => x !== t) },
}
// move the clock on, firing the held pushes that come due
async function wait(ms) {
  clock += ms
  for (const t of timers.filter((x) => x.at <= clock)) { timers = timers.filter((x) => x !== t); t.fn() }
  await settled()
}

beforeEach(() => {
  calls = []
  answer = () => Response.json({ ok: true })
  clock = 1_000_000
  timers = []
  reset(() => clock, fakeTimers)
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: init.body })
    return answer(String(url), init)
  }
})
afterEach(() => { globalThis.fetch = realFetch })

const ntfy = { type: "ntfy", topic: "t-123" }
const ctx = (protocol, extra = {}) => ({
  protocol, agent: "claude", session: "sess-1", cwd: "/home/ted/code/magpie-plugins", origin: "local",
  model: "claude-opus", state: {}, ...extra,
  options: { channels: [ntfy], ...(extra.options ?? {}) },
})
const minutes = (n) => { clock += n * 60_000 }

// one request/reply pair, each with a context of its own as the gateway gives
async function exchange(protocol, body, reply, extra = {}) {
  const c = ctx(protocol, extra)
  onRequest(body, c)
  onResponse(reply, c)
  await settled()
  return c
}

// ---- Anthropic Messages (Claude Code) ----
const tools = [{ name: "Bash", input_schema: { type: "object" } }]
const aUser = { model: "m", tools, messages: [{ role: "user", content: "fix the test" }] }
const aToolUse = { type: "message", role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] }
const aResult = { model: "m", tools, messages: [...aUser.messages, { role: "assistant", content: aToolUse.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] }] }
const aFinal = { type: "message", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "All tests pass now." }] }

test("a long Claude Code turn is pushed once, when the model stops asking for tools", async () => {
  await exchange("anthropic", aUser, aToolUse)
  minutes(4)
  await exchange("anthropic", aResult, aToolUse)
  expect(calls).toHaveLength(0)
  minutes(2)
  await exchange("anthropic", aResult, aFinal)
  expect(calls).toHaveLength(1)
  expect(calls[0].url).toBe("https://ntfy.sh")
  const sent = JSON.parse(calls[0].body)
  expect(sent.topic).toBe("t-123")
  expect(sent.title).toBe("✅ Claude Code done · magpie-plugins")
  expect(sent.message).toContain("took 6 min")
  expect(sent.message).toContain("Model: claude-opus")
  expect(sent.message).not.toContain("All tests pass") // text is opt-in
})

test("a short turn sends nothing", async () => {
  await exchange("anthropic", aUser, aToolUse)
  minutes(1)
  await exchange("anthropic", aResult, aFinal)
  expect(calls).toHaveLength(0)
})

test("a new user message restarts the turn's clock", async () => {
  await exchange("anthropic", aUser, aToolUse)
  minutes(10)
  await exchange("anthropic", aUser, aToolUse) // the user interrupted and asked again
  minutes(1)
  await exchange("anthropic", aResult, aFinal)
  expect(calls).toHaveLength(0)
})

test("side calls without tools neither open nor close a turn", async () => {
  await exchange("anthropic", aUser, aToolUse)
  minutes(5)
  const title = { model: "haiku", messages: [{ role: "user", content: "title this" }] }
  const c = await exchange("anthropic", title, aFinal)
  expect(c.state.notify).toBeUndefined()
  await exchange("anthropic", aResult, aFinal)
  expect(calls).toHaveLength(1)
})

test("a failed request ends the turn with a failure push after the hold, unless errors is off", async () => {
  await exchange("anthropic", aUser, aToolUse)
  minutes(5)
  await exchange("anthropic", aResult, null, { success: false })
  expect(calls).toHaveLength(0) // held back
  await wait(59_000)
  expect(calls).toHaveLength(0)
  await wait(1_000)
  expect(calls).toHaveLength(1)
  const sent = JSON.parse(calls[0].body)
  expect(sent.title).toStartWith("❌ Claude Code failed")
  expect(sent.message).toContain("took 5 min") // timed to the failure, not the hold
  calls = []
  await exchange("anthropic", aUser, aToolUse, { options: { errors: false } })
  minutes(5)
  await exchange("anthropic", aResult, null, { success: false, options: { errors: false } })
  expect(calls).toHaveLength(0)
})

test("a failure the agent retries sends no ❌, and the turn's clock keeps running", async () => {
  await exchange("anthropic", aUser, aToolUse)
  minutes(4)
  await exchange("anthropic", aResult, null, { success: false }) // 529
  await wait(10_000)
  await exchange("anthropic", aResult, aFinal) // the agent's retry
  await wait(120_000)
  expect(calls).toHaveLength(1)
  expect(JSON.parse(calls[0].body).title).toStartWith("✅")
})

test("Esc (a failure) then a new message continues the same turn", async () => {
  await exchange("anthropic", aUser, aToolUse)
  minutes(5)
  await exchange("anthropic", aResult, null, { success: false })
  await wait(20_000)
  await exchange("anthropic", aUser, aToolUse)
  await wait(120_000)
  expect(calls).toHaveLength(0)
})

// ---- Claude Code subagents share their parent's session ----
const subUser = { model: "m", tools, messages: [{ role: "user", content: "Search the repo for TODOs and list them" }] }
const subToolUse = { ...aToolUse, content: [{ type: "tool_use", id: "s1", name: "Grep", input: {} }] }
const subResult = { model: "m", tools, messages: [...subUser.messages, { role: "assistant", content: subToolUse.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: "s1", content: "x" }] }] }
const subFinal = { ...aFinal, content: [{ type: "text", text: "Found 3 TODOs." }] }
const taskUse = { ...aToolUse, content: [{ type: "tool_use", id: "t1", name: "Task", input: {} }] }

test("a subagent's end sends no push and leaves the main turn's clock alone", async () => {
  await exchange("anthropic", aUser, taskUse) // the main agent starts a subagent
  minutes(2)
  await exchange("anthropic", subUser, subToolUse) // the subagent, same session
  minutes(4)
  await exchange("anthropic", subResult, subFinal) // it ends after 4 min: no push
  expect(calls).toHaveLength(0)
  minutes(1)
  await exchange("anthropic", aResult, aFinal) // the main turn ends, 7 min in
  expect(calls).toHaveLength(1)
  expect(JSON.parse(calls[0].body).message).toContain("took 7 min")
})

test("parallel subagents are all nested; a later conversation in the session is not", async () => {
  await exchange("anthropic", aUser, taskUse)
  await exchange("anthropic", subUser, subToolUse)
  await exchange("anthropic", { ...subUser, messages: [{ role: "user", content: "Read the docs folder" }] }, subFinal)
  minutes(5)
  await exchange("anthropic", subResult, subFinal)
  expect(calls).toHaveLength(0)
  await exchange("anthropic", aResult, aFinal)
  expect(calls).toHaveLength(1)
  // the main turn is over; a new conversation (/clear) in the same session pushes as usual
  calls = []
  minutes(1)
  await exchange("anthropic", subUser, subToolUse)
  minutes(4)
  await exchange("anthropic", subResult, subFinal)
  expect(calls).toHaveLength(1)
})

test("a subagent whose first request beats the parent reply's onResponse is still nested", async () => {
  // Claude Code runs Task tool_use blocks while the reply still streams, and
  // magpie calls onResponse only after the last byte: the subagent's request
  // reaches onRequest first
  const main = ctx("anthropic")
  onRequest(aUser, main)
  minutes(1)
  await exchange("anthropic", subUser, subToolUse) // while the parent is mid-request
  onResponse(taskUse, main) // the parent's two-Task reply finishes
  await exchange("anthropic", { ...subUser, messages: [{ role: "user", content: "Read the docs folder" }] }, subToolUse)
  minutes(4)
  await exchange("anthropic", subResult, subFinal)
  expect(calls).toHaveLength(0)
  await exchange("anthropic", aResult, aFinal)
  expect(calls).toHaveLength(1)
  expect(JSON.parse(calls[0].body).message).toContain("took 5 min")
})

test("a conversation left waiting stops making new ones nested", async () => {
  // no session: agent and folder are the base, and nesting is never inferred
  const noSession = { session: undefined, agent: "crush" }
  await exchange("chat", { tools: [{}], messages: [{ role: "user", content: "a" }] }, { choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{}] } }] }, noSession)
  minutes(5) // quit during the tool run; a new conversation in the same folder
  const b = { tools: [{}], messages: [{ role: "user", content: "b" }] }
  await exchange("chat", b, { choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{}] } }] }, noSession)
  minutes(5)
  await exchange("chat", { ...b, messages: [...b.messages, { role: "tool", content: "x" }] }, { choices: [{ finish_reason: "stop", message: { content: "ok" } }] }, noSession)
  expect(calls).toHaveLength(1)
  // a real session: a parent unseen for 15 minutes no longer counts
  calls = []
  await exchange("anthropic", aUser, taskUse, { session: "s9" })
  minutes(16)
  await exchange("anthropic", subUser, subToolUse, { session: "s9" })
  minutes(4)
  await exchange("anthropic", subResult, subFinal, { session: "s9" })
  expect(calls).toHaveLength(1)
})

// ---- compaction and background agents, from captured Claude Code bodies ----
// fixtures/claude-2.1.316 holds request bodies recorded from the real
// `claude` 2.1.316 (`claude -p` with a sandbox HOME / CLAUDE_CONFIG_DIR and
// ANTHROPIC_BASE_URL at a recording endpoint), with each long
// <system-reminder>, the system prompt and the tool schemas cut short; the
// order and shape of the content blocks are as sent. `reply` is what the
// endpoint answered.
const fx = (name) => JSON.parse(readFileSync(new URL(`./fixtures/claude-2.1.316/${name}.json`, import.meta.url), "utf8"))
const send1 = async (name, extra = {}) => { const f = fx(name); return exchange("anthropic", f.body, f.reply, { session: f.session, ...extra }) }

test("captured auto-compaction during a tool loop neither ends nor restarts the turn", async () => {
  expect(compacting(fx("autocompact-1-start").body, "anthropic")).toBe(false)
  expect(compacting(fx("autocompact-2-compact").body, "anthropic")).toBe(true) // the prompt follows "CRITICAL: …", after the tool_result
  expect(continued(fx("autocompact-3-continued").body, "anthropic")).toBe(true) // after the <system-reminder> blocks
  await send1("autocompact-1-start")
  minutes(16)
  await send1("autocompact-2-compact") // plain text and end_turn
  expect(calls).toHaveLength(0)
  await send1("autocompact-3-continued") // new first words
  minutes(4)
  await send1("autocompact-4-tool")
  await send1("autocompact-5-done")
  expect(calls).toHaveLength(1)
  expect(JSON.parse(calls[0].body).message).toContain("took 20 min")
})

test("captured /compact after a turn, then a new message: one push per turn, each timed from its own message", async () => {
  await send1("compact-1-start")
  minutes(5)
  await send1("compact-2-done")
  expect(calls).toHaveLength(1)
  expect(JSON.parse(calls[0].body).message).toContain("took 5 min")
  minutes(1)
  expect(compacting(fx("compact-3-compact").body, "anthropic")).toBe(true)
  await send1("compact-3-compact")
  expect(calls).toHaveLength(1)
  const f = fx("compact-4-continued") // the summary as a string, then "/compact" caveats and the user's text
  expect(continued(f.body, "anthropic")).toBe(true)
  const c = ctx("anthropic", { session: f.session })
  onRequest(f.body, c)
  minutes(4)
  onResponse(f.reply, c)
  await settled()
  expect(calls).toHaveLength(2)
  expect(JSON.parse(calls[1].body).message).toContain("took 4 min")
})

test("every compaction wording in the binary is found anywhere in the last user message", () => {
  const f = fx("autocompact-2-compact").body
  const part = f.messages.at(-1).content.findIndex((p) => p.type === "text" && p.text.startsWith("CRITICAL"))
  for (const w of [
    "Your task is to create a detailed summary of the conversation so far, paying close attention",
    "Your task is to create a detailed summary of the RECENT portion of the conversation — the messages that follow",
    "Your task is to create a detailed summary of this conversation.",
    "Summarize the transcript inside <summary></summary> tags. Include relevant information",
  ]) {
    const content = f.messages.at(-1).content.map((p, i) => i === part ? { ...p, text: `CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.\n\n${w}` } : p)
    expect(compacting({ ...f, messages: [...f.messages.slice(0, -1), { role: "user", content }] }, "anthropic")).toBe(true)
  }
  expect(compacting(fx("compact-2-done").body, "anthropic")).toBe(false)
})

test("a subagent that compacts and continues stays nested, and never takes over the main turn", async () => {
  const main = fx("agent-1-main"), sub = fx("agent-2-subagent")
  const session = main.session
  const subTool = { ...aToolUse }
  await send1("agent-1-main") // main asks for the Agent tool and waits
  await exchange("anthropic", sub.body, subTool, { session })
  minutes(10)
  const compact = fx("autocompact-2-compact").body.messages.at(-1).content.find((p) => p.type === "text" && p.text.startsWith("CRITICAL"))
  const subCompact = { ...sub.body, messages: [...sub.body.messages, { role: "assistant", content: subTool.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }, compact] }] }
  await exchange("anthropic", subCompact, fx("autocompact-2-compact").reply, { session })
  const cont = fx("autocompact-3-continued").body
  await exchange("anthropic", cont, aToolUse, { session })
  minutes(1)
  await exchange("anthropic", { ...cont, messages: [...cont.messages, { role: "assistant", content: aToolUse.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] }] }, aFinal, { session })
  expect(calls).toHaveLength(0) // the subagent's end
  // with no compaction seen, a continued conversation in a busy session is a new, nested one
  await exchange("anthropic", { ...cont, messages: [{ role: "user", content: [...cont.messages[0].content, { type: "text", text: "other" }] }] }, aFinal, { session })
  expect(calls).toHaveLength(0)
  minutes(2)
  const launched = { ...main.body, messages: [...main.body.messages, { role: "assistant", content: main.reply.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_agent", content: "done" }] }] }
  await exchange("anthropic", launched, aFinal, { session })
  expect(calls).toHaveLength(1)
  expect(JSON.parse(calls[0].body).message).toContain("took 13 min")
})

test("captured background Agent: the turn ends when the agent has reported back, not when the main conversation pauses", async () => {
  expect(notificationOnly(fx("agent-4-notified").body, "anthropic")).toBe(true)
  expect(opensTurn(fx("agent-4-notified").body, "anthropic")).toBe(false)
  expect(background(fx("agent-3-launched").body, "anthropic")).toEqual({ launched: ["toolu_agent"], stopped: [], interim: [], agents: { toolu_agent: "ae13a2280b760859f" } })
  expect(background(fx("agent-4-notified").body, "anthropic")).toEqual({ launched: [], stopped: ["toolu_agent"], interim: [], agents: {} })
  await send1("agent-1-main")
  minutes(1)
  await send1("agent-3-launched") // "Agent launched, waiting." and end_turn
  expect(calls).toHaveLength(0)
  const sub = fx("agent-2-subagent"), c = ctx("anthropic", { session: sub.session })
  onRequest(sub.body, c) // the agent's first request comes after its parent paused
  minutes(6)
  onResponse(sub.reply, c)
  await settled()
  expect(calls).toHaveLength(0) // the agent's end
  await send1("agent-4-notified")
  expect(calls).toHaveLength(1)
  expect(JSON.parse(calls[0].body).message).toContain("took 7 min")
})

test("captured notification that carries another reminder (the agent ran Bash) still ends the turn once, timed from the user's message", async () => {
  const n = fx("agent-bash-5-notified").body
  expect(n.messages.at(-1).content).toHaveLength(2) // <tools-used-before-summary>, then the notification
  expect(notificationOnly(n, "anthropic")).toBe(true)
  expect(opensTurn(n, "anthropic")).toBe(false)
  const acp = '<acp tokens="12" type="text">m00001</acp>\n'
  const tagged = { ...n, messages: [...n.messages.slice(0, -1), { role: "user", content: n.messages.at(-1).content.map((p) => ({ ...p, text: `${acp}${p.text}` })) }] }
  expect(notificationOnly(tagged, "anthropic")).toBe(true)
  expect(opensTurn(tagged, "anthropic")).toBe(false)
  // a reminder alone, or a reminder beside words the user typed, is not a notification
  const typed = { ...n, messages: [...n.messages.slice(0, -1), { role: "user", content: [n.messages.at(-1).content[0], { type: "text", text: "and also fix the docs" }] }] }
  expect(notificationOnly(typed, "anthropic")).toBe(false)
  await send1("agent-bash-1-main")
  minutes(1)
  await send1("agent-bash-3-launched") // the main conversation stops for now
  const sub = fx("agent-bash-2-subagent"), c = ctx("anthropic", { session: sub.session })
  onRequest(sub.body, c)
  minutes(5)
  onResponse(sub.reply, c)
  minutes(5)
  await send1("agent-bash-4-subagent-done")
  expect(calls).toHaveLength(0)
  await send1("agent-bash-5-notified")
  expect(calls).toHaveLength(1)
  expect(JSON.parse(calls[0].body).message).toContain("took 11 min")
})

test("a retried request carries the same launch twice; the agent is still counted once", async () => {
  await send1("agent-1-main")
  minutes(1)
  const l = fx("agent-3-launched")
  await exchange("anthropic", l.body, null, { session: l.session, success: false }) // 529: Claude Code sends the same body again
  await send1("agent-3-launched")
  minutes(10)
  await wait(0)
  expect(calls).toHaveLength(0)
  await send1("agent-4-notified")
  expect(calls).toHaveLength(1)
  expect(JSON.parse(calls[0].body).message).toContain("took 11 min")
})

// a recorded run, request by request in the order Claude Code sent them, with
// `gap` minutes before each; returns how many pushes there were after each
const recorded = (prefix) => readdirSync(new URL("./fixtures/claude-2.1.316/", import.meta.url)).filter((f) => f.startsWith(prefix + "-")).sort().map((f) => f.slice(0, -5))
async function replay(names, gap) {
  const after = []
  for (const name of names) { minutes(gap); await send1(name); after.push(calls.length) }
  return after
}

test("captured: an agent's notification that arrives while the main conversation is still working rides in a tool_result, and still counts", async () => {
  const names = recorded("agent-busy") // main: Agent (background), then three Bash calls; the notification comes with the first Bash result
  expect(background(fx("agent-busy-05").body, "anthropic")).toEqual({ launched: [], stopped: ["toolu_ag1"], interim: [], agents: {} })
  expect(await replay(names, 2)).toEqual([0, 0, 0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 12 min")
})

test("captured: two background agents in one reply; the turn ends when both have reported, even if the first notifies twice", async () => {
  const names = recorded("agent-two") // 06 is the first agent's notification, 08 the second's
  expect(background(fx("agent-two-04").body, "anthropic").launched).toEqual(["toolu_a", "toolu_b"])
  const twice = [...names.slice(0, 6), "agent-two-06", ...names.slice(6)]
  expect(await replay(twice, 2)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 16 min")
})

test("captured: a Workflow runs in the background like an Agent and holds the turn", async () => {
  expect(background(fx("workflow-03").body, "anthropic").launched).toEqual(["toolu_wf"])
  expect(await replay(recorded("workflow"), 3)).toEqual([0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 12 min")
})

test("captured: a foreground Agent is an ordinary subagent; a background Bash command doesn't hold the turn", async () => {
  expect(await replay(recorded("agent-foreground"), 3)).toEqual([0, 0, 0, 1])
  reset(() => clock, fakeTimers); calls = []
  // the main conversation stops while the command runs: that is the end of
  // the turn (a dev server never stops); the notification after it is no
  // new turn of the user's, and too short to push on its own
  expect(background(fx("bash-background-02").body, "anthropic").launched).toEqual([])
  expect(await replay(recorded("bash-background"), 3)).toEqual([0, 1, 1])
})

test("captured (interactive): you type while a background agent runs; the push still waits for the agent, timed from your new message", async () => {
  expect(opensTurn(fx("agent-queued-06").body, "anthropic")).toBe(true) // "hello there", typed while the agent works
  expect(await replay(recorded("agent-queued"), 2)).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 4 min")
})

test("an Agent result that only quotes the launch text (a file read, say) launches nothing", () => {
  const l = fx("agent-3-launched").body
  const read = { ...l, messages: [...l.messages.slice(0, -2), { role: "assistant", content: [{ type: "tool_use", id: "toolu_read", name: "Read", input: {} }] }, { role: "user", content: [{ ...l.messages.at(-1).content[0], tool_use_id: "toolu_read" }] }] }
  expect(background(read, "anthropic").launched).toEqual([])
})

test("captured: an agent that stops with background work of its own notifies twice; the first note is interim and the turn waits for the second, which names only the agent", async () => {
  // 02/04/06 are the agent: it starts a background Bash command and stops; 05
  // says it may be interim; the command ends, the agent goes on by itself (06)
  // and notifies again (07) with its <task-id> and no <tool-use-id>
  expect(background(fx("agent-interim-03").body, "anthropic")).toEqual({ launched: ["toolu_ag_int"], stopped: [], interim: [], agents: { toolu_ag_int: "a15d8133fab6acdfa" } })
  expect(fx("agent-interim-05").body.messages.at(-1).content.at(-1).text).toContain("<status>completed</status>")
  expect(background(fx("agent-interim-05").body, "anthropic")).toMatchObject({ stopped: [], interim: ["toolu_ag_int"] })
  expect(fx("agent-interim-07").body.messages.at(-1).content.at(-1).text).not.toContain("<tool-use-id>")
  expect(background(fx("agent-interim-07").body, "anthropic").stopped).toEqual(["a15d8133fab6acdfa"])
  expect(await replay(recorded("agent-interim"), 2)).toEqual([0, 0, 0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 12 min")
})

test("captured: SendMessage to an agent that has finished resumes it and holds the turn until it notifies again, under the SendMessage call's id", async () => {
  // 04 is the agent's first notification, 05 the SendMessage call, 06 the
  // agent going on with the message, 07 the "resumedAgentId" result after which
  // the main conversation stops and says it's waiting, 08 the notification
  expect(background(fx("sendmessage-07").body, "anthropic")).toEqual({ launched: ["toolu_send"], stopped: [], interim: [], agents: { toolu_send: "a30dced5371a10fb5" } })
  expect(background(fx("sendmessage-08").body, "anthropic").stopped).toEqual(["toolu_send"])
  expect(await replay(recorded("sendmessage"), 2)).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 14 min")
})

test("captured: a message sent while the agent works (queued) launches nothing; one that arrives too late makes its notification interim, and the turn waits for the next", async () => {
  // 05: "Message queued for delivery", no resumedAgentId; 07: the agent's
  // notification says it is being resumed with the message; 08 is the next
  expect(background(fx("late-message-05").body, "anthropic")).toEqual({ launched: [], stopped: [], interim: [], agents: {} })
  expect(background(fx("late-message-07").body, "anthropic")).toMatchObject({ stopped: [], interim: ["toolu_ag_race"] })
  expect(background(fx("late-message-08").body, "anthropic").stopped).toEqual(["a3e9a0241c2ccf282"])
  expect(await replay(recorded("late-message"), 2)).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 14 min")
})

test("a final notification whose <result> quotes the interim sentence still ends the agent", () => {
  const f = JSON.parse(JSON.stringify(fx("agent-interim-07")))
  const b = f.body.messages.at(-1).content.at(-1)
  b.text = b.text.replace("<result>Background command finished: bgdone.</result>",
    '<result>grep found: "This agent stopped with background work of its own still running" in cli.js</result>')
  expect(background(f.body, "anthropic").stopped).toEqual(["a15d8133fab6acdfa"])
})

test("a final notification whose <result> quotes the late-message sentence still ends the agent, and the turn pushes", async () => {
  const f = JSON.parse(JSON.stringify(fx("late-message-08")))
  const b = f.body.messages.at(-1).content.find((p) => p.text?.includes("<task-notification>"))
  b.text = b.text.replace("<result>Hello (follow-up done).</result>", "<result>The agent is being resumed with them and will notify again</result>")
  expect(background(f.body, "anthropic")).toMatchObject({ stopped: ["a3e9a0241c2ccf282"], interim: [] })
  const names = recorded("late-message")
  expect(await replay(names.slice(0, -1), 2)).toEqual([0, 0, 0, 0, 0, 0, 0])
  minutes(2)
  await exchange("anthropic", f.body, f.reply, { session: f.session })
  expect(calls).toHaveLength(1)
})

test("an interim agent that never resumes doesn't silence later turns", async () => {
  for (const n of ["agent-interim-01","agent-interim-02","agent-interim-03","agent-interim-04","agent-interim-05"]) { minutes(2); await send1(n) }
  const f = fx("agent-interim-05")
  const next = { ...f.body, messages: [...f.body.messages, { role: "assistant", content: [{ type: "text", text: "ok" }] }, { role: "user", content: "now fix the other bug" }] }
  await exchange("anthropic", next, aToolUse, { session: f.session })
  minutes(10)
  const next2 = { ...next, messages: [...next.messages, { role: "assistant", content: aToolUse.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] }] }
  await exchange("anthropic", next2, aFinal, { session: f.session })
  expect(calls).toHaveLength(1)
})

test("an interim agent is still held until your next message, and its late final notification after that is harmless", async () => {
  // the turn that launched it doesn't push while it is out (as before)
  expect(await replay(recorded("agent-interim").slice(0, 5), 2)).toEqual([0, 0, 0, 0, 0])
  minutes(60)
  expect(calls).toHaveLength(0)
  // your next message drops it, and that turn pushes
  const f = fx("agent-interim-05")
  const next = { ...f.body, messages: [...f.body.messages, { role: "assistant", content: [{ type: "text", text: "ok" }] }, { role: "user", content: "now fix the other bug" }] }
  await exchange("anthropic", next, aToolUse, { session: f.session })
  minutes(5)
  const next2 = { ...next, messages: [...next.messages, { role: "assistant", content: aToolUse.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] }] }
  await exchange("anthropic", next2, aFinal, { session: f.session })
  expect(calls).toHaveLength(1)
  // the agent's final notification arrives later: one short notification-only
  // turn, no second push
  minutes(1)
  const late = fx("agent-interim-07")
  const fin = { ...next2, messages: [...next2.messages, { role: "assistant", content: aFinal.content }, late.body.messages.at(-1)] }
  await exchange("anthropic", fin, late.reply, { session: f.session })
  expect(calls).toHaveLength(1)
})

test("an older run's notification riding in with the SendMessage resume doesn't end the resumed run (built by hand)", async () => {
  // sendmessage-04's notification (the first run: toolu_ag_send, same
  // <task-id>) arrives in the same message as 07's resumedAgentId result
  const names = recorded("sendmessage")
  const old = fx("sendmessage-04").body.messages.at(-1).content.find((p) => p.text?.includes("<task-notification>"))
  const f = JSON.parse(JSON.stringify(fx("sendmessage-07")))
  f.body.messages.at(-1).content.push(old)
  expect(background(f.body, "anthropic")).toMatchObject({ launched: ["toolu_send"], stopped: ["toolu_ag_send"] })
  expect(await replay(names.filter((n) => n !== "sendmessage-04" && n !== "sendmessage-07" && n !== "sendmessage-08"), 2)).toEqual([0, 0, 0, 0, 0])
  minutes(2); await exchange("anthropic", f.body, f.reply, { session: f.session })
  expect(calls).toHaveLength(0) // "Message sent, waiting for its reply.": still held
  minutes(2); await send1("sendmessage-08")
  expect(calls).toHaveLength(1)
})

test("SendMessage that resumes an agent whose last note was interim replaces its old call: the resumed run's notification ends the turn (built by hand)", async () => {
  const names = recorded("sendmessage")
  const f4 = JSON.parse(JSON.stringify(fx("sendmessage-04")))
  const b = f4.body.messages.at(-1).content.find((p) => p.text?.includes("<task-notification>"))
  b.text = b.text.replace(/<note>[\s\S]*?<\/note>/, "<note>This agent stopped with background work of its own still running. It may resume on its own when that work completes or reports, and the same task-id notifies again if it does; the result below may be interim.</note>")
  expect(background(f4.body, "anthropic")).toMatchObject({ stopped: [], interim: ["toolu_ag_send"] })
  const after = []
  for (const n of names) {
    minutes(2)
    const f = n === "sendmessage-04" ? f4 : fx(n)
    await exchange("anthropic", f.body, f.reply, { session: f.session })
    after.push(calls.length)
  }
  expect(after).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
})

test("a SendMessage that failed, or that waited and brought the agent's report back in its result, launches nothing", () => {
  const f = fx("sendmessage-07").body, r = f.messages.at(-1).content[0]
  const withResult = (content, extra = {}) => ({ ...f, messages: [...f.messages.slice(0, -1), { role: "user", content: [{ ...r, content, ...extra }] }] })
  expect(background(withResult([{ type: "text", text: '{"success":false,"message":"Agent not found"}' }]), "anthropic").launched).toEqual([])
  expect(background(withResult([{ type: "text", text: '{"success":true,"message":"done: the report"}' }]), "anthropic").launched).toEqual([])
  expect(background(withResult(r.content, { is_error: true }), "anthropic").launched).toEqual([])
  // the same text from another tool (a file read) is no resume either
  const read = { ...f, messages: [...f.messages.slice(0, -2), { role: "assistant", content: [{ type: "tool_use", id: "toolu_send", name: "Read", input: {} }] }, f.messages.at(-1)] }
  expect(background(read, "anthropic").launched).toEqual([])
})

// the same, for runs recorded from the real codex 0.166.0 (codex exec, and
// the TUI for subagent-nowait) against a local recording endpoint
const cxDir = new URL("./fixtures/codex-0.166.0/", import.meta.url)
const cx = (name) => JSON.parse(readFileSync(new URL(`${name}.json`, cxDir), "utf8"))
async function cxReplay(prefix, gap) {
  const after = []
  for (const f of readdirSync(cxDir).filter((f) => f.startsWith(prefix + "-")).sort()) {
    const r = cx(f.slice(0, -5))
    minutes(gap)
    await exchange("responses", r.body, r.reply, { agent: "codex", session: r.session })
    after.push(calls.length)
  }
  return after
}

test("captured Codex auto-compaction, local (custom provider) and remote (OpenAI): one push, timed from the user's message", async () => {
  expect(compacting(cx("compact-local-03").body, "responses")).toBe(true)
  expect(opensTurn(cx("compact-local-04").body, "responses")).toBe(false) // the summary, as a user message
  expect(await cxReplay("compact-local", 3)).toEqual([0, 0, 0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 18 min")
  reset(() => clock, fakeTimers); calls = []
  expect(compacting(cx("compact-remote-03").body, "responses")).toBe(true) // ends with compaction_trigger, tools and all
  expect(await cxReplay("compact-remote", 3)).toEqual([0, 0, 0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 18 min")
})

test("captured Codex subagents: told apart by thread id, nested by client_metadata, and their notification is not the user's words", async () => {
  // every Codex conversation's first user message is the same <environment_context>
  expect(firstWords(cx("subagent-wait-03").body, "responses")).not.toBe(firstWords(cx("subagent-wait-01").body, "responses"))
  expect(firstWords(cx("subagent-wait-03").body, "responses")).toBe(`codex thread ${cx("subagent-wait-03").body.client_metadata.thread_id}`)
  expect(subagent(cx("subagent-wait-03").body, "responses")).toBe(true)
  expect(subagent(cx("subagent-wait-01").body, "responses")).toBe(false)
  const review = { ...cx("subagent-wait-03").body, client_metadata: { ...cx("subagent-wait-03").body.client_metadata, "x-openai-subagent": "review" } }
  expect(subagent(review, "responses")).toBe(false) // /review is yours to wait for
  expect(opensTurn(cx("subagent-wait-05").body, "responses")).toBe(false) // <subagent_notification>
  expect(await cxReplay("subagent-wait", 3)).toEqual([0, 0, 0, 0, 1]) // spawn, wait_agent, the subagent's two requests, the end
  expect(JSON.parse(calls[0].body).message).toContain("took 12 min")
  reset(() => clock, fakeTimers); calls = []
  // the parent stopped before its subagent's first request: still nested
  expect(await cxReplay("subagent-nowait", 5)).toEqual([0, 1, 1, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 5 min")
})

test("without client_metadata, a Codex conversation is still told apart by its first user message that isn't Codex's own block", () => {
  const strip = (b) => { const { client_metadata, ...rest } = b; return rest }
  expect(firstWords(strip(cx("subagent-wait-01").body), "responses")).toBe("CX_SPAWN please")
  expect(firstWords(strip(cx("subagent-wait-03").body), "responses")).toBe("SUBTASK_CX: run sleep 3 then echo hi")
})

test("Codex remote compaction neither ends nor restarts the turn", async () => {
  const rTools = [{ type: "function", name: "shell" }]
  const user = { type: "message", role: "user", content: [{ type: "input_text", text: "refactor the parser" }] }
  const call = { status: "completed", output: [{ type: "function_call", name: "shell" }] }
  const done = { status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }] }
  const x = { agent: "codex" }
  await exchange("responses", { tools: rTools, input: [user] }, call, x)
  minutes(10)
  await exchange("responses", { tools: rTools, input: [user, { type: "function_call_output", output: "x" }, { type: "compaction_trigger" }] }, { status: "completed", output: [{ type: "compaction", encrypted_content: "…" }] }, x)
  expect(calls).toHaveLength(0)
  const after = [{ type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>…</environment_context>" }] }, { type: "compaction", encrypted_content: "…" }]
  await exchange("responses", { tools: rTools, input: after }, call, x)
  minutes(5)
  await exchange("responses", { tools: rTools, input: [...after, { type: "function_call_output", output: "y" }] }, done, x)
  expect(calls).toHaveLength(1)
  expect(JSON.parse(calls[0].body).message).toContain("took 15 min")
})

test("Codex local compaction sends no tools, and its summary carries the turn on", async () => {
  expect(hasTools({ input: [{ role: "user", content: "You are performing a CONTEXT CHECKPOINT COMPACTION." }] }, "responses")).toBe(false)
  expect(continued({ input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Another language model started to solve this problem and produced a summary…" }] }] }, "responses")).toBe(true)
  expect(compacting({ input: [{ type: "message", role: "user", content: "fix it" }] }, "responses")).toBe(false)
  expect(continued(aUser, "anthropic")).toBe(false)
})

test("a conversation is told apart by its first words' text, not cache markers", () => {
  const a = { messages: [{ role: "user", content: [{ type: "text", text: "hi", cache_control: { type: "ephemeral" } }] }] }
  const b = { messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }, { role: "assistant", content: "x" }, { role: "user", content: [{ type: "tool_result", content: "r" }] }] }
  expect(firstWords(a, "anthropic")).toBe(firstWords(b, "anthropic"))
  expect(firstWords({ input: [{ type: "function_call_output" }] }, "responses")).toBe("")
  expect(firstWords({ input: [{ type: "message", role: "developer", content: "d" }, { role: "user", content: [{ type: "input_text", text: "go" }] }] }, "responses")).toBe("go")
  expect(firstWords({ contents: [{ role: "user", parts: [{ text: "g" }] }] }, "gemini")).toBe("g")
})

test("a Responses request with no user message stays in the conversation it continues", async () => {
  const rTools = [{ type: "function", name: "shell" }]
  const open = { tools: rTools, input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "go" }] }] }
  const cont = { tools: rTools, previous_response_id: "r1", input: [{ type: "function_call_output", call_id: "c", output: "x" }] }
  const call = { status: "completed", output: [{ type: "function_call", name: "shell" }] }
  const done = { status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }] }
  await exchange("responses", open, call, { agent: "codex" })
  minutes(4)
  await exchange("responses", cont, done, { agent: "codex" })
  expect(calls).toHaveLength(1)
  expect(JSON.parse(calls[0].body).title).toBe("✅ Codex done · magpie-plugins")
})

// ---- re-recorded against newer clients: claude 2.1.325 and codex 0.169.0 ----
// The same rigs (fake endpoints that log every request and answer by script),
// `claude -p` or its TUI in a pty, `codex exec` or its TUI; trimmed the same way.
const fxIn = (dir, name) => JSON.parse(readFileSync(new URL(`./fixtures/${dir}/${name}.json`, import.meta.url), "utf8"))
const recordedIn = (dir, prefix) => readdirSync(new URL(`./fixtures/${dir}/`, import.meta.url)).filter((f) => f.startsWith(prefix + "-")).sort().map((f) => f.slice(0, -5))
async function replayIn(dir, protocol, prefix, gap) {
  const after = []
  for (const name of recordedIn(dir, prefix)) {
    const f = fxIn(dir, name)
    minutes(gap)
    await exchange(protocol, f.body, f.reply, { session: f.session, ...(protocol === "responses" ? { agent: "codex" } : {}) })
    after.push(calls.length)
  }
  return after
}
const CC = "claude-2.1.325", CX = "codex-0.169.0"
const cc = (name) => fxIn(CC, name), cx9 = (name) => fxIn(CX, name)
// one request whose reply comes `took` minutes later
async function slow(dir, protocol, name, took) {
  const f = fxIn(dir, name), c = ctx(protocol, { session: f.session })
  onRequest(f.body, c)
  minutes(took)
  onResponse(f.reply, c)
  await settled()
}
const lastText = (body) => { const c = body.messages.at(-1).content; return typeof c === "string" ? c : c.map((p) => p.text ?? "").join("\n") }

test("captured 2.1.325: a background agent's progress-summary requests (2.1.318+) stay inside the agent and never end the turn", async () => {
  // 04 and 06 are the summary requests: the agent's own transcript forked,
  // tools and all, with the "Describe your most recent action" prompt as the
  // newest user text, answered with plain text and end_turn
  for (const n of ["agent-progress-04", "agent-progress-06"]) {
    expect(lastText(cc(n).body)).toContain("Describe your most recent action in 3-5 words")
    expect(ending(cc(n).reply, "anthropic").done).toBe(true)
  }
  expect(opensTurn(cc("agent-progress-04").body, "anthropic")).toBe(true) // the prompt alone
  expect(opensTurn(cc("agent-progress-06").body, "anthropic")).toBe(false) // the prompt beside the last tool_result
  // the first one folds the prompt into the agent's first user message, so it
  // reads as a conversation of its own; the later one is the agent's conversation
  expect(firstWords(cc("agent-progress-04").body, "anthropic")).not.toBe(firstWords(cc("agent-progress-02").body, "anthropic"))
  expect(firstWords(cc("agent-progress-06").body, "anthropic")).toBe(firstWords(cc("agent-progress-02").body, "anthropic"))
  expect(background(cc("agent-progress-03").body, "anthropic").launched).toEqual(["toolu_ag_bg"])
  expect(await replayIn(CC, "anthropic", "agent-progress", 2)).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 14 min")
})

// the captured requests, in an order a longer agent run sends them, with
// `gap` minutes before each; returns how many pushes there were after each
async function steps(list) {
  const after = []
  for (const [gap, f] of list) {
    minutes(gap)
    const x = typeof f === "string" ? cc(f) : f
    await exchange("anthropic", x.body, x.reply, { session: x.session })
    after.push(calls.length)
  }
  return after
}

test("a progress-summary request is a side call: it neither opens nor closes a turn, and leaves the agent's turn alone", async () => {
  expect(progressSummary(cc("agent-progress-04").body, "anthropic")).toBe(true) // folded into the first message
  expect(progressSummary(cc("agent-progress-06").body, "anthropic")).toBe(true) // beside the last tool_result
  for (const n of ["agent-progress-01", "agent-progress-02", "agent-progress-05", "agent-progress-08", "compact-twice-02", "autocompact-03"])
    expect(progressSummary(cc(n).body, "anthropic")).toBe(false)
  // the words quoted by the user are no summary request
  expect(progressSummary({ messages: [{ role: "user", content: "why does it say Describe your most recent action in 3-5 words?" }] }, "anthropic")).toBe(false)
  expect(progressSummary({ messages: [{ role: "user", content: '<acp tokens="1" type="text">m1</acp>\nDescribe your most recent action in 3-5 words' }] }, "anthropic")).toBe(true)
  expect(progressSummary(cc("agent-progress-04").body, "responses")).toBe(false)
  const P = (i) => `agent-progress-0${i}`
  // a foreground Agent: the main conversation waits on the call, quiet, while
  // the agent works through three tool rounds with summaries between them
  // (05 and 06 sent again for the third round, as a longer run would). Before
  // the summaries were set aside, the one at 06 ended the agent's turn, the
  // agent's next request came after the parent had been quiet 15 min and was
  // taken for a conversation of its own, and the next summary pushed
  // "done · took 20 min" from the middle of the agent's work.
  const main = cc(P(1))
  const back = { session: main.session, body: { ...main.body, messages: [...main.body.messages, { role: "assistant", content: main.reply.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_ag_bg", content: "Slept twice, done." }] }] }, reply: { type: "message", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "The agent finished." }] } }
  expect(await steps([[0, P(1)], [0, P(2)], [0.5, P(4)], [0.5, P(5)], [0.5, P(6)], [16, P(5)], [20, P(6)], [20, P(7)], [0, back]])).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 58 min")
  // a background Agent that outlasts the two hours its parent is held quiet
  reset(() => clock, fakeTimers); calls = []
  expect(await steps([[0, P(1)], [0, P(2)], [0, P(3)], [0.5, P(4)], [0.5, P(5)], [0.5, P(6)], [125, P(5)], [20, P(6)], [20, P(7)], [0, P(8)]])).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 2 h 47 min")
})

// Claude Code 2.1.259 (from the binary): when you come back after being
// away, or on /recap, the CLI forks the conversation, tools and all, with
// this prompt as the newest user message, and shows the reply as a one-line
// recap. Nothing the user typed: it must neither open nor close a turn.
const recapBody = { model: "m", tools, messages: [
  { role: "user", content: "fix the test" },
  { role: "assistant", content: [{ type: "text", text: "All tests pass now." }] },
  { role: "user", content: "The user stepped away and is coming back. Recap in under 40 words, 1-2 plain sentences, no markdown. Lead with the overall goal and current task, then the one next action. Skip root-cause narrative, fix internals, secondary to-dos, and em-dash tangents." },
] }
const recapReply = { type: "message", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Fixing the flaky test; next, tidy the helper." }] }

test("Claude Code's session recap is a side call: it neither opens nor closes a turn", async () => {
  expect(recap(recapBody, "anthropic")).toBe(true)
  // a front end's tag ahead of the prompt (ACP) doesn't stop it being a recap
  const wrappedRecap = { ...recapBody, messages: [...recapBody.messages.slice(0, -1), { role: "user", content: '<acp tokens="64" type="text" time="2026-12-29 09:19:26">m00744</acp>\n' + recapBody.messages.at(-1).content }] }
  expect(recap(wrappedRecap, "anthropic")).toBe(true)
  // it offers tools and looks like a user turn otherwise: that is why it needs the check
  expect(hasTools(recapBody, "anthropic")).toBe(true)
  expect(opensTurn(recapBody, "anthropic")).toBe(true)
  expect(recap(aUser, "anthropic")).toBe(false)
  // the same words quoted by the user are not a recap request
  expect(recap({ messages: [{ role: "user", content: "why did you send 'The user stepped away and is coming back. Recap in under 40 words'?" }] }, "anthropic")).toBe(false)
  expect(recap({ messages: [{ role: "user", content: '<acp tokens="1" type="text">m1</acp>\nwhy did you send \'The user stepped away and is coming back. Recap in under 40 words\'?' }] }, "anthropic")).toBe(false)
  expect(recap(recapBody, "chat")).toBe(false)
  // with minMinutes 0 the recap would push a "done" of its own seconds after the real turn
  await exchange("anthropic", aUser, aFinal, { options: { minMinutes: 0 } })
  await exchange("anthropic", recapBody, recapReply, { options: { minMinutes: 0 } })
  await exchange("anthropic", wrappedRecap, recapReply, { options: { minMinutes: 0 } })
  expect(calls).toHaveLength(1)
})

test("a recap while a turn runs neither restarts its clock nor ends it", async () => {
  const c = ctx("anthropic", { options: { minMinutes: 0 } })
  onRequest(aUser, c)
  minutes(4)
  const rc = ctx("anthropic", { options: { minMinutes: 0 } })
  onRequest(recapBody, rc)
  expect(rc.state.notify).toBeUndefined()
  onResponse(recapReply, rc) // no state: the recap's reply touches nothing
  minutes(1)
  onResponse(aFinal, c)
  await settled()
  expect(calls).toHaveLength(1)
  expect(JSON.parse(calls[0].body).message).toContain("took 5 min")
})

test("captured 2.1.325: an agent that stops with background work of its own is interim until it notifies again", async () => {
  expect(background(cc("agent-interim-05").body, "anthropic").interim).toEqual(["toolu_ag_int"])
  expect(await replayIn(CC, "anthropic", "agent-interim", 2)).toEqual([0, 0, 0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 12 min")
})

test("captured 2.1.325: SendMessage to a finished agent resumes it and holds the turn; one to a running agent makes its notification interim", async () => {
  expect(background(cc("sendmessage-07").body, "anthropic")).toEqual({ launched: ["toolu_send"], stopped: [], interim: [], agents: { toolu_send: "a55ae11abbf84b673" } })
  expect(await replayIn(CC, "anthropic", "sendmessage", 2)).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 14 min")
  reset(() => clock, fakeTimers); calls = []
  expect(background(cc("late-message-05").body, "anthropic").launched).toEqual([]) // "Message queued for delivery…"
  expect(background(cc("late-message-06").body, "anthropic").interim).toEqual(["toolu_ag_race"])
  expect(background(cc("late-message-08").body, "anthropic").stopped).toEqual(["a0a227ba3bcb7965c"])
  expect(await replayIn(CC, "anthropic", "late-message", 2)).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 14 min")
})

test("captured 2.1.325 (TUI): /compact twice in a row sends one summary request; the next message is a turn of its own", async () => {
  await slow(CC, "anthropic", "compact-twice-01", 5)
  expect(calls).toHaveLength(1)
  expect(compacting(cc("compact-twice-02").body, "anthropic")).toBe(true)
  await slow(CC, "anthropic", "compact-twice-02", 1)
  expect(calls).toHaveLength(1)
  // the second /compact ran locally ("Not enough messages to compact.") and
  // rides as caveats in the next message, after the summary
  const f = cc("compact-twice-03")
  expect(continued(f.body, "anthropic")).toBe(true)
  expect(JSON.stringify(f.body.messages[0].content)).toContain("Not enough messages to compact.")
  minutes(1)
  await slow(CC, "anthropic", "compact-twice-03", 4)
  expect(calls).toHaveLength(2)
  expect(JSON.parse(calls[1].body).message).toContain("took 4 min")
})

test("captured 2.1.325 (TUI): /compact, a message, /compact again: each message pushes, the summaries never do", async () => {
  await slow(CC, "anthropic", "compact-again-01", 5)
  await slow(CC, "anthropic", "compact-again-02", 1)
  await slow(CC, "anthropic", "compact-again-03", 4)
  expect(calls).toHaveLength(2)
  const again = cc("compact-again-04").body // compacting the conversation that went on from the first summary
  expect(compacting(again, "anthropic") && continued(again, "anthropic")).toBe(true)
  await slow(CC, "anthropic", "compact-again-04", 1)
  expect(calls).toHaveLength(2)
  await slow(CC, "anthropic", "compact-again-05", 6)
  expect(calls).toHaveLength(3)
  expect(JSON.parse(calls[2].body).message).toContain("took 6 min")
})

test("captured 2.1.325: auto-compaction mid tool loop neither ends nor restarts the turn", async () => {
  expect(compacting(cc("autocompact-02").body, "anthropic")).toBe(true)
  expect(continued(cc("autocompact-03").body, "anthropic")).toBe(true)
  expect(await replayIn(CC, "anthropic", "autocompact", 2)).toEqual([0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 8 min")
})

const turnMeta = (f) => JSON.parse(f.body.client_metadata["x-codex-turn-metadata"])

test("captured Codex 0.169.0: a plain turn, and a subagent told apart by thread id and nested by client_metadata and headers", async () => {
  expect(await replayIn(CX, "responses", "turn", 3)).toEqual([0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 3 min")
  reset(() => clock, fakeTimers); calls = []
  const sub = cx9("subagent-wait-03")
  expect(sub.headers["x-openai-subagent"]).toBe("collab_spawn")
  expect(sub.headers["x-codex-parent-thread-id"]).toBe(cx9("subagent-wait-01").body.client_metadata.thread_id)
  expect(sub.body.client_metadata["x-openai-subagent"]).toBe("collab_spawn")
  expect(turnMeta(sub).thread_source).toBe("subagent")
  expect(subagent(sub.body, "responses")).toBe(true)
  expect(firstWords(sub.body, "responses")).toBe(`codex thread ${sub.body.client_metadata.thread_id}`)
  expect(opensTurn(cx9("subagent-wait-05").body, "responses")).toBe(false) // <subagent_notification>, still a user message
  expect(await replayIn(CX, "responses", "subagent-wait", 3)).toEqual([0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 12 min")
})

test("captured Codex 0.169.0 (TUI): the parent ends its turn before its subagent; the title request is a side call; the notification rides in with your next message", async () => {
  expect(hasTools(cx9("subagent-nowait-02").body, "responses")).toBe(false) // "Generate a concise, single-line task title…"
  expect(turnMeta(cx9("subagent-nowait-02")).thread_source).toBe("thread_title")
  expect(await replayIn(CX, "responses", "subagent-nowait", 3)).toEqual([0, 0, 1, 1, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 6 min")
  reset(() => clock, fakeTimers); calls = []
  const next = cx9("subagent-followup-06").body
  expect(next.input.at(-2).content[0].text.startsWith("<subagent_notification>")).toBe(true)
  expect(opensTurn(next, "responses")).toBe(true)
  expect(await replayIn(CX, "responses", "subagent-followup", 3)).toEqual([0, 0, 1, 1, 1, 1, 1, 2])
  expect(JSON.parse(calls[1].body).message).toContain("took 6 min")
})

test("captured Codex 0.169.0: auto-compaction, local (custom provider) and remote (openai provider): one push, timed from the user's message", async () => {
  expect(compacting(cx9("compact-local-03").body, "responses")).toBe(true)
  expect(turnMeta(cx9("compact-local-03")).request_kind).toBe("compaction")
  expect(continued(cx9("compact-local-04").body, "responses")).toBe(true)
  expect(await replayIn(CX, "responses", "compact-local", 3)).toEqual([0, 0, 0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 18 min")
  reset(() => clock, fakeTimers); calls = []
  expect(cx9("compact-remote-03").body.input.at(-1).type).toBe("compaction_trigger")
  expect(await replayIn(CX, "responses", "compact-remote", 3)).toEqual([0, 0, 0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 18 min")
})

test("captured Codex 0.169.0 (TUI): a queued message keeps its thread id and is a turn of its own; one steered into a running turn restarts its clock", async () => {
  const thread = cx9("queued-01").body.client_metadata.thread_id
  expect(cx9("queued-04").body.client_metadata.thread_id).toBe(thread)
  expect(firstWords(cx9("queued-04").body, "responses")).toBe(firstWords(cx9("queued-01").body, "responses"))
  expect(await replayIn(CX, "responses", "queued", 3)).toEqual([0, 0, 1, 1, 1, 2])
  expect(calls.map((c) => JSON.parse(c.body).message.split("\n")[0])).toEqual(["took 6 min", "took 6 min"])
  reset(() => clock, fakeTimers); calls = []
  expect(cx9("steer-03").body.input.at(-1).content[0].text).toBe("CX_QUEUED steer") // after the tool's output, mid-turn
  expect(await replayIn(CX, "responses", "steer", 3)).toEqual([0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 6 min")
})

test("includeText adds the reply, cut to maxTextLength; lang zh", async () => {
  const o = { includeText: true, maxTextLength: 10, lang: "zh" }
  await exchange("anthropic", aUser, aToolUse, { options: o })
  minutes(3)
  await exchange("anthropic", aResult, aFinal, { options: o })
  const sent = JSON.parse(calls[0].body)
  expect(sent.title).toBe("✅ Claude Code 完成 · magpie-plugins")
  expect(sent.message).toContain("用时 3 分钟")
  expect(sent.message).toContain("All tests …")
})

test("cooldown: two turns closing within it send one push", async () => {
  await exchange("anthropic", aUser, aFinal, { options: { minMinutes: 0, cooldownSeconds: 60 } })
  await exchange("anthropic", aUser, aFinal, { options: { minMinutes: 0, cooldownSeconds: 60 } })
  expect(calls).toHaveLength(1)
})

test("only local requests count unless allOrigins; agents off the list are left alone", async () => {
  await exchange("anthropic", aUser, aFinal, { origin: "gateway-key", options: { minMinutes: 0 } })
  await exchange("anthropic", aUser, aFinal, { session: "s1b", origin: "remote", options: { minMinutes: 0 } })
  await exchange("anthropic", aUser, aFinal, { session: "s2", options: { minMinutes: 0, agents: ["codex"] } })
  expect(calls).toHaveLength(0)
  await exchange("anthropic", aUser, aFinal, { session: "s3", origin: "gateway-key", options: { minMinutes: 0, allOrigins: true } })
  await exchange("anthropic", aUser, aFinal, { session: "s4", origin: "remote", options: { minMinutes: 0, allOrigins: true } })
  expect(calls).toHaveLength(2)
})

test("no channel, no work", async () => {
  const c = ctx("anthropic", { options: { channels: [] } })
  onRequest(aUser, c)
  expect(c.state.notify).toBeUndefined()
})

test("a channel that answers an error code is not ok", async () => {
  answer = () => Response.json({ errcode: 310000, errmsg: "sign not match" })
  expect((await send({ type: "dingtalk", webhook: "https://oapi.dingtalk.com/robot/send?access_token=x" }, m)).ok).toBe(false)
})

test("a thrown fetch never reaches the request", async () => {
  answer = () => { throw new Error("offline") }
  expect(await exchange("anthropic", aUser, aFinal, { options: { minMinutes: 0 } })).toBeDefined()
  expect(calls).toHaveLength(1)
  expect((await send(ntfy, m)).ok).toBe(false)
})

test("the suggested options send nowhere until a topic is filled in", async () => {
  const pkg = await Bun.file(new URL("./package.json", import.meta.url)).json()
  expect(options(pkg.magpie.options).channels).toEqual([])
})

test("durations and agent names read well", () => {
  const w = { s: "s", min: "min", h: "h" }
  expect(duration(45_000, w)).toBe("45 s")
  expect(duration(12 * 60_000, w)).toBe("12 min")
  expect(duration(125 * 60_000, w)).toBe("2 h 5 min")
  expect(duration(120 * 60_000, w)).toBe("2 h")
  expect(message({ agent: "other", cwd: "" }, 60_000, true, "", options({})).title).toBe("✅ Other done")
})

// ---- the other APIs ----
test("Responses (Codex): function calls keep the turn open, a message closes it", () => {
  const body = { tools: [{ type: "function", name: "shell" }], input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "go" }] }] }
  expect(opensTurn(body, "responses")).toBe(true)
  expect(opensTurn({ ...body, input: [...body.input, { type: "function_call_output", call_id: "c", output: "x" }] }, "responses")).toBe(false)
  expect(opensTurn({ input: "hi" }, "responses")).toBe(true)
  expect(ending({ status: "completed", output: [{ type: "function_call", name: "shell" }] }, "responses").done).toBe(false)
  expect(ending({ status: "completed", output: [{ type: "local_shell_call" }] }, "responses").done).toBe(false)
  expect(ending({ status: "incomplete", output: [] }, "responses").done).toBe(false)
  expect(ending({ status: "completed", output: [{ type: "reasoning" }, { type: "message", role: "assistant", content: [{ type: "output_text", text: "done" }] }] }, "responses")).toEqual({ done: true, text: "done" })
})

test("Chat completions", () => {
  expect(opensTurn({ messages: [{ role: "user", content: "x" }] }, "chat")).toBe(true)
  expect(opensTurn({ messages: [{ role: "tool", content: "x" }] }, "chat")).toBe(false)
  expect(ending({ choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{}] } }] }, "chat").done).toBe(false)
  expect(ending({ choices: [{ finish_reason: "length", message: { content: "x" } }] }, "chat").done).toBe(false)
  expect(ending({ choices: [{ finish_reason: "stop", message: { content: "ok" } }] }, "chat")).toEqual({ done: true, text: "ok" })
  expect(ending({ error: { message: "x" } }, "chat").done).toBe(false)
})

test("Gemini", () => {
  expect(hasTools({ tools: [{ functionDeclarations: [{ name: "a" }] }] }, "gemini")).toBe(true)
  expect(hasTools({ tools: [{}] }, "gemini")).toBe(false)
  expect(opensTurn({ contents: [{ role: "user", parts: [{ text: "x" }] }] }, "gemini")).toBe(true)
  expect(opensTurn({ contents: [{ role: "user", parts: [{ functionResponse: { name: "a" } }] }] }, "gemini")).toBe(false)
  expect(ending({ candidates: [{ finishReason: "STOP", content: { parts: [{ functionCall: { name: "a" } }] } }] }, "gemini").done).toBe(false)
  expect(ending({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "hm", thought: true }, { text: "ok" }] } }] }, "gemini")).toEqual({ done: true, text: "ok" })
})

test("Anthropic: max_tokens and server tools keep the turn open", () => {
  expect(ending({ stop_reason: "max_tokens", content: [{ type: "text", text: "x" }] }, "anthropic").done).toBe(false)
  expect(ending({ stop_reason: "end_turn", content: [{ type: "server_tool_use" }] }, "anthropic").done).toBe(false)
  expect(opensTurn({ messages: [{ role: "user", content: [{ type: "text", text: "x" }] }] }, "anthropic")).toBe(true)
})

// ---- channels ----
const m = { title: "T", body: "B", ok: true, event: { kind: "done" } }

test("each channel posts where and what its service documents", async () => {
  await send({ type: "ntfy", topic: "x", server: "https://ntfy.example.com/", token: "tk" }, m)
  expect(calls.at(-1).url).toBe("https://ntfy.example.com")
  expect(calls.at(-1).init.headers.authorization).toBe("Bearer tk")

  await send({ type: "bark", key: "K" }, m)
  expect(calls.at(-1).url).toBe("https://api.day.app/push")
  expect(JSON.parse(calls.at(-1).body)).toMatchObject({ device_key: "K", title: "T", body: "B", group: "magpie" })

  await send({ type: "gotify", server: "https://gotify.example.com/", token: "tk123" }, m)
  expect(calls.at(-1).url).toBe("https://gotify.example.com/message")
  expect(calls.at(-1).init.headers["X-Gotify-Key"]).toBe("tk123")
  expect(JSON.parse(calls.at(-1).body)).toEqual({ title: "T", message: "B" })

  await send({
    type: "gotify", server: "https://gotify.example.com/", token: "tk123",
    priority: 8, extras: { "client::display": { contentType: "text/markdown" } },
  }, m)
  expect(JSON.parse(calls.at(-1).body)).toEqual({
    title: "T", message: "B", priority: 8, extras: { "client::display": { contentType: "text/markdown" } },
  })

  // 0 is a real priority (an application made quiet), not "unset"
  await send({ type: "gotify", server: "https://gotify.example.com/", token: "tk123", priority: 0 }, m)
  expect(JSON.parse(calls.at(-1).body)).toEqual({ title: "T", message: "B", priority: 0 })

  await send({ type: "serverchan", key: "SCT123abc" }, m)
  expect(calls.at(-1).url).toBe("https://sctapi.ftqq.com/SCT123abc.send")
  expect(calls.at(-1).body).toBe("title=T&desp=B")
  await send({ type: "serverchan", key: "sctp42tXYZ" }, m)
  expect(calls.at(-1).url).toBe("https://42.push.ft07.com/send/sctp42tXYZ.send")

  await send({ type: "wecom", webhook: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=k" }, m)
  expect(JSON.parse(calls.at(-1).body)).toEqual({ msgtype: "text", text: { content: "T\nB" } })

  await send({ type: "telegram", token: "123:abc", chatId: 42 }, m)
  expect(calls.at(-1).url).toBe("https://api.telegram.org/bot123:abc/sendMessage")
  expect(JSON.parse(calls.at(-1).body)).toMatchObject({ chat_id: 42, text: "T\nB" })

  await send({ type: "webhook", url: "https://hooks.example.com/x", headers: { "x-k": "v" } }, m)
  expect(calls.at(-1).init.headers["x-k"]).toBe("v")
  expect(JSON.parse(calls.at(-1).body)).toEqual({ title: "T", body: "B", event: { kind: "done" } })
})

test("Feishu sends an interactive card and signs it with the robot's secret", async () => {
  await send({ type: "feishu", webhook: "https://open.feishu.cn/open-apis/bot/v2/hook/x", secret: "s3" }, m)
  const f = JSON.parse(calls.at(-1).body)
  expect(f.msg_type).toBe("interactive")
  expect(f.sign).toBe(createHmac("sha256", `${f.timestamp}\ns3`).update("").digest("base64"))
  expect(f.card.schema).toBe("2.0")
  expect(f.card.header.title.content).toBe("T")
  expect(f.card.header.template).toBe("green")
  expect(f.card.body.elements[0].text).toEqual({ tag: "plain_text", content: "B" })

  await send({ type: "dingtalk", webhook: "https://oapi.dingtalk.com/robot/send?access_token=x", secret: "SEC" }, m)
  const u = new URL(calls.at(-1).url)
  const ts = u.searchParams.get("timestamp")
  expect(u.searchParams.get("sign")).toBe(createHmac("sha256", "SEC").update(`${ts}\nSEC`).digest("base64"))
})

test("a Feishu card: the header names the task, fields become tiles, the reply stays plain text", async () => {
  const o = options({ lang: "zh", includeText: true, maxTextLength: 20 })
  const done = message({ agent: "claude", model: "claude-opus", cwd: "/w/magpie-plugins" }, 12 * 60_000, true, "All *tests* pass", o)
  await send({ type: "feishu", webhook: "https://x" }, done)
  let c = JSON.parse(calls.at(-1).body).card
  expect(c.header.title.content).toBe("magpie-plugins") // the task, not agent and state
  expect(c.header.template).toBe("green")
  expect(c.header.icon).toEqual({ tag: "standard_icon", token: "done_outlined", color: "green" })
  expect(c.body.elements[0].tag).toBe("column_set")
  expect(c.body.elements[0].columns.map((col) => col.elements.map((e) => e.text.content))).toEqual([
    ["Agent", "Claude Code"], ["用时", "12 分钟"], ["模型", "claude-opus"],
  ])
  // plain_text in a foldable panel, not markdown: the reply can't restyle the card
  expect(c.body.elements[1].tag).toBe("collapsible_panel")
  expect(c.body.elements[1].expanded).toBe(true)
  expect(c.body.elements[1].header.title.content).toBe("回复")
  expect(c.body.elements[1].elements[0].text).toEqual({ tag: "plain_text", content: "All *tests* pass", text_color: "grey" })

  const en = message({ agent: "claude", cwd: "" }, 60_000, true, "ok", options({ includeText: true }))
  await send({ type: "feishu", webhook: "https://x" }, en)
  c = JSON.parse(calls.at(-1).body).card
  expect(c.body.elements[1].header.title.content).toBe("Reply")

  const failed = message({ agent: "codex", cwd: "" }, 60_000, false, "", options({}))
  await send({ type: "feishu", webhook: "https://x" }, failed)
  c = JSON.parse(calls.at(-1).body).card
  expect(c.header.title.content).toBe("Codex failed") // no project: the title stands in
  expect(c.header.template).toBe("red")
  expect(c.header.icon).toEqual({ tag: "standard_icon", token: "error-hollow_filled", color: "red" })
  expect(c.body.elements[0].columns[0].elements.map((e) => e.text.content)).toEqual(["Agent", "Codex"])

  await send({ type: "feishu", webhook: "https://x" }, signInMessage({ provider: "codex", providerName: "Codex", account: "me@example.com", state: "signed-out" }, options({})))
  c = JSON.parse(calls.at(-1).body).card
  expect(c.header.title.content).toBe("Codex account me@example.com signed out")
  expect(c.header.template).toBe("orange")
  expect(c.header.icon).toEqual({ tag: "standard_icon", token: "warning_outlined", color: "orange" })
  expect(c.body.elements[0].text).toEqual({ tag: "plain_text", content: "Sign in again in magpie." })

  const interrupted = interruptedMessage({ agent: "claude", model: "claude-opus", cwd: "/w/magpie-plugins" }, 8_000, options({ lang: "zh" }), "tool")
  await send({ type: "feishu", webhook: "https://x" }, interrupted)
  c = JSON.parse(calls.at(-1).body).card
  expect(c.header.template).toBe("orange")
  expect(c.header.icon).toEqual({ tag: "standard_icon", token: "warning_outlined", color: "orange" })
  expect(c.body.elements[0].columns[1].elements[1].text.content).toBe("8 秒")
})

test("a channel missing what it needs is dropped from the options", () => {
  expect(usable({ type: "ntfy" })).toBe(false)
  expect(usable({ type: "telegram", token: "x" })).toBe(false)
  expect(usable({ type: "gotify", server: "https://example.com" })).toBe(false)
  expect(usable({ type: "gotify", token: "x" })).toBe(false)
  expect(usable({ type: "gotify", server: "https://example.com", token: "x" })).toBe(true)
  expect(usable({ type: "nope", url: "x" })).toBe(false)
  expect(usable({ type: "bark", key: "k", off: true })).toBe(false)
  expect(options({ channels: [{ type: "ntfy" }, ntfy] }).channels).toEqual([ntfy])
  expect(options({ channels: ntfy, agents: "claude, codex" }).agents).toEqual(["claude", "codex"])
})

test("Bark's success answer (code 200) is a success", async () => {
  answer = () => Response.json({ code: 200, message: "success" })
  expect((await send({ type: "bark", key: "K" }, m)).ok).toBe(true)
})

test("Gotify's errorDescription is read on failure", async () => {
  answer = () => Response.json({ error: "Unauthorized", errorCode: 401, errorDescription: "bad token" }, { status: 401 })
  const r = await send({ type: "gotify", server: "https://gotify.example.com", token: "bad" }, m)
  expect(r.ok).toBe(false)
  expect(r.error).toBe("bad token")
})

// ---- accounts signed out (magpie's onSignIn) ----
// shannnnnks on X: in gateway mode one Codex account of several is signed
// out now and then; a push says so, to sign it in again.
const signedOut = { provider: "codex", providerName: "Codex", account: "me@example.com", state: "signed-out" }
const signInCtx = (opts = {}) => ({ options: { channels: [ntfy], ...opts }, signal: new AbortController().signal })

test("an account signed out is pushed, on by default", async () => {
  onSignIn(signedOut, signInCtx())
  await settled()
  expect(calls.length).toBe(1)
  const sent = JSON.parse(calls[0].body)
  expect(sent.title).toBe("⚠️ Codex account me@example.com signed out")
  expect(sent.message).toBe("Sign in again in magpie.")
  expect(sent.tags).toEqual(["warning"])
})

test("a sign-in push follows lang", async () => {
  onSignIn(signedOut, signInCtx({ lang: "zh" }))
  onSignIn({ provider: "claude", providerName: "Claude", account: "a@b.c", state: "ending", endsAt: new Date(clock + 2.5 * 86_400_000).toISOString() }, signInCtx({ lang: "zh" }))
  await settled()
  expect(calls.map((c) => JSON.parse(c.body).title)).toEqual([
    "⚠️ Codex 账号 me@example.com 已登出",
    "⚠️ Claude 账号 a@b.c 的登录将在 3 天后失效",
  ])
  expect(JSON.parse(calls[0].body).message).toBe("请在 magpie 中重新登录。")
})

test("a Claude sign-in ending is pushed with its days left", () => {
  const m = signInMessage({ provider: "claude", providerName: "Claude", account: "a@b.c", state: "ending", endsAt: new Date(clock + 86_400_000).toISOString() }, options({}))
  expect(m.title).toBe("⚠️ Claude account a@b.c: sign-in ends in 1 day")
  expect(m.event).toEqual({ kind: "ending", provider: "claude", account: "a@b.c", endsAt: new Date(clock + 86_400_000).toISOString() })
})

test("accounts: false sends no sign-in push", async () => {
  onSignIn(signedOut, signInCtx({ accounts: false }))
  await settled()
  expect(calls.length).toBe(0)
})

test("one account's sign-in push waits out its cooldown", async () => {
  onSignIn(signedOut, signInCtx())
  onSignIn(signedOut, signInCtx())
  onSignIn({ ...signedOut, account: "other@example.com" }, signInCtx())
  await settled()
  expect(calls.length).toBe(2)
  await wait(61 * 60_000)
  onSignIn(signedOut, signInCtx())
  await settled()
  expect(calls.length).toBe(3)
})

test("an event that isn't a sign-in sends nothing", async () => {
  onSignIn({ ...signedOut, state: "renewed" }, signInCtx())
  onSignIn(null, signInCtx())
  onSignIn(signedOut, { options: { channels: [] } })
  await settled()
  expect(calls.length).toBe(0)
})

test("a webhook gets the sign-in event", async () => {
  onSignIn(signedOut, signInCtx({ channels: [{ type: "webhook", url: "https://hook.example.com/x" }] }))
  await settled()
  expect(JSON.parse(calls[0].body)).toEqual({
    title: "⚠️ Codex account me@example.com signed out", body: "Sign in again in magpie.",
    event: { kind: "signed-out", provider: "codex", account: "me@example.com" },
  })
})

// meili145 on X: the page's switch turns every push off without touching channels
test("enabled: false sends no turn push and no sign-in push, enabled by default", async () => {
  await exchange("anthropic", aUser, aFinal, { options: { minMinutes: 0, enabled: false } })
  onSignIn(signedOut, signInCtx({ enabled: false }))
  await settled()
  expect(calls.length).toBe(0)
  await exchange("anthropic", aUser, aFinal, { options: { minMinutes: 0 } })
  expect(calls.length).toBe(1)
})

// the page ships with the package and keeps what it doesn't edit
test("the page is declared and shipped", () => {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"))
  expect(pkg.magpie.page.file).toBe("page/index.html")
  for (const f of ["index.html", "app.js", "i18n.js", "style.css"]) expect(readdirSync(new URL("./page/", import.meta.url))).toContain(f)
  expect(pkg.files).toEqual(expect.arrayContaining(["page/*.html", "page/*.js", "page/*.css"]))
})

test("every module the hooks import is shipped", () => {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"))
  for (const f of ["notify.hooks.mjs", "turn.mjs", "titles.mjs", "channels.mjs", "feishu.mjs"]) expect(pkg.files).toContain(f)
  // the status screen's terminal viewer ships with the package too
  expect(pkg.files).toContain("screen.mjs")
  expect(readdirSync(new URL("./", import.meta.url))).toContain("screen.mjs")
})

test("the status screen protocol is documented, shipped and matches the events", () => {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"))
  for (const f of ["PROTOCOL.md", "protocol.schema.json"]) {
    expect(pkg.files).toContain(f)
    expect(readdirSync(new URL("./", import.meta.url))).toContain(f)
  }
  const schema = JSON.parse(readFileSync(new URL("./protocol.schema.json", import.meta.url), "utf8"))
  expect(schema.$schema).toContain("2020-12")
  expect(schema.properties.v.const).toBe(1)
  expect(schema.properties.kind.enum).toEqual(["start", "title", "tool", "resume", "waiting", "heartbeat", "done", "failed"])
  expect(schema.required).toEqual(expect.arrayContaining(["v", "kind", "seq", "time", "turn", "agent", "agentName", "model", "project", "cwd", "via", "session", "title", "text"]))
  // every kind-specific and optional field named in the protocol has a definition
  const optional = ["contextTokens", "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "cacheHitPercent", "contextWindow", "contextPercent"]
  for (const f of ["query", "sessionTitle", "previousTitle", "restarted", "tools", "count", "calls", "tool", "elapsedMs", "seconds", "background", "state", "ok", "excerpt", ...optional]) expect(schema.properties).toHaveProperty(f)
  // the title kind requires sessionTitle
  const titleRule = schema.allOf.find((r) => r.if?.properties?.kind?.const === "title")
  expect(titleRule.then.required).toEqual(["sessionTitle"])
  // the human doc covers every kind the schema allows
  const doc = readFileSync(new URL("./PROTOCOL.md", import.meta.url), "utf8")
  for (const k of schema.properties.kind.enum) expect(doc).toContain("`" + k + "`")
  for (const f of schema.required) expect(doc).toContain("`" + f + "`")
  for (const f of ["sessionTitle", "previousTitle", ...optional]) expect(doc).toContain("`" + f + "`")
})

// ---- claude 2.1.330: progress summaries written from short notes ----
// 2.1.330 writes a subagent's progress label from short notes when the small
// fast model may write it (a first-party API key) or on Bedrock / Vertex /
// Foundry / a gateway: one user message (<task>, <recent_steps>,
// <started_not_finished>, then "Describe the agent's most recent action"),
// its own system prompt, and no tools. Otherwise it still forks the agent's
// transcript with the "Describe your most recent action" prompt, as 2.1.325.
// Both recorded from the TUI with a background agent running 2 x 40 s.
const C330 = "claude-2.1.330", c330 = (name) => fxIn(C330, name)

test("captured 2.1.330: notes-based progress summaries carry no tools, so they never open or end a turn", async () => {
  for (const n of ["agent-notes-04", "agent-notes-06"]) {
    const b = c330(n).body
    expect(lastText(b)).toContain("Describe the agent's most recent action in 3-5 words")
    expect(b.messages.length).toBe(1)
    expect(hasTools(b, "anthropic")).toBe(false)
    expect(ending(c330(n).reply, "anthropic").done).toBe(true)
  }
  expect(await replayIn(C330, "anthropic", "agent-notes", 2)).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
  expect(JSON.parse(calls[0].body).message).toContain("took 14 min")
})

test("captured 2.1.330: transcript-based progress summaries are still side calls", async () => {
  for (const n of ["agent-progress-04", "agent-progress-06"]) expect(progressSummary(c330(n).body, "anthropic")).toBe(true)
  for (const n of ["agent-progress-01", "agent-progress-02", "agent-progress-05", "agent-progress-08"]) expect(progressSummary(c330(n).body, "anthropic")).toBe(false)
  expect(await replayIn(C330, "anthropic", "agent-progress", 2)).toEqual([0, 0, 0, 0, 0, 0, 0, 1])
})

test("captured 2.1.330: a long background agent run with summaries between its rounds pushes once, when the agent reports back", async () => {
  // 01-02 the main conversation launches the agent; 03, 05, 07 are the
  // agent's rounds (05 and 06 sent again, as a longer run would); 04 and 06
  // the summaries; 08 the task-notification the main conversation answers
  for (const prefix of ["agent-notes", "agent-progress"]) {
    reset(() => clock, fakeTimers); calls = []
    const F = (i) => `${prefix}-0${i}`
    const got = await steps([[0, F(1)], [0, F(2)], [0, F(3)], [0.5, F(4)], [0.5, F(5)], [0.5, F(6)], [16, F(5)], [20, F(6)], [20, F(7)], [0, F(8)]].map(([g, n]) => [g, c330(n)]))
    expect(got).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 1])
  }
})

// ---- the status screen: every step of a running turn on an ntfy topic ----
const SCR = "http://192.168.31.36:18080"
// format "text" for the human-line tests; scrJson() is the default: the event as JSON
const scrOpts = (extra = {}) => ({ channels: [], screen: { enabled: true, server: SCR, topic: "magpie-claude-status", heartbeatSeconds: 0, format: "text", ...extra } })
const scrJson = (extra = {}) => ({ channels: [], screen: { enabled: true, server: SCR, topic: "magpie-claude-status", heartbeatSeconds: 0, ...extra } })
const scrCalls = () => calls.map((c) => JSON.parse(c.body))
const payloads = () => scrCalls().map((m) => JSON.parse(m.message))
const aBash = { type: "message", role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npm test" } }] }
const aReadUse = { type: "message", role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "t2", name: "Read", input: { file_path: "/home/ted/code/magpie-plugins/turn.mjs" } }] }

test("toolCalls reads the tools each API's reply asks for", () => {
  expect(toolCalls(aBash, "anthropic")).toEqual([{ name: "Bash", input: { command: "npm test" } }])
  expect(toolCalls(aFinal, "anthropic")).toEqual([])
  expect(toolCalls({ type: "message", content: [{ type: "server_tool_use", name: "web_search", input: { query: "x" } }] }, "anthropic")).toEqual([{ name: "web_search", input: { query: "x" } }])
  expect(toolCalls({ status: "completed", output: [{ type: "function_call", name: "shell", arguments: "{\"command\":[\"ls\",\"-la\"]}" }, { type: "message" }] }, "responses")).toEqual([{ name: "shell", input: { command: ["ls", "-la"] } }])
  expect(toolCalls({ output: [{ type: "local_shell_call", action: { type: "exec", command: ["ls", "-la"] } }] }, "responses")).toEqual([{ name: "shell", input: { command: "ls -la" } }])
  expect(toolCalls({ choices: [{ message: { tool_calls: [{ function: { name: "read", arguments: "{\"path\":\"a.txt\"}" } }] } }] }, "chat")).toEqual([{ name: "read", input: { path: "a.txt" } }])
  expect(toolCalls({ choices: [{ message: { function_call: { name: "f", arguments: "not json" } } }] }, "chat")).toEqual([{ name: "f", input: {} }])
  expect(toolCalls({ candidates: [{ content: { parts: [{ functionCall: { name: "g", args: { q: 1 } } }] } }] }, "gemini")).toEqual([{ name: "g", input: { q: 1 } }])
  expect(toolCalls({ error: { message: "x" } }, "anthropic")).toEqual([])
  expect(toolCalls(null, "anthropic")).toEqual([])
})

test("toolBrief names what a tool call is about, on one line", () => {
  expect(toolBrief("Bash", { command: "npm test", description: "run tests" })).toBe("npm test")
  expect(toolBrief("Bash", { command: "a\n  b   c" })).toBe("a b c")
  expect(toolBrief("Read", { file_path: "/a/b.txt", offset: 1 })).toBe("/a/b.txt")
  expect(toolBrief("Edit", { file_path: "x.js", old_string: "a", new_string: "b" })).toBe("x.js")
  expect(toolBrief("NotebookEdit", { notebook_path: "n.ipynb" })).toBe("n.ipynb")
  expect(toolBrief("Grep", { pattern: "TODO", path: "src" })).toBe("TODO")
  expect(toolBrief("Glob", { pattern: "**/*.mjs" })).toBe("**/*.mjs")
  expect(toolBrief("WebFetch", { url: "https://x.y", prompt: "sum" })).toBe("https://x.y")
  expect(toolBrief("WebSearch", { query: "magpie hooks" })).toBe("magpie hooks")
  expect(toolBrief("Agent", { description: "find bugs", prompt: "look" })).toBe("find bugs")
  expect(toolBrief("Task", { description: "research" })).toBe("research")
  expect(toolBrief("mcp__x__thing", { alpha: 1, beta: "two" })).toBe("{\"alpha\":1,\"beta\":\"two\"}")
  expect(toolBrief("Bash", { command: "x".repeat(50) }, 10)).toBe("xxxxxxxxx…")
  expect(toolBrief("Bash", {})).toBe("")
})

test("status screen: off by default; no topic, no screen; the top switch turns it off", async () => {
  const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"))
  expect(options(pkg.magpie.options).screen).toEqual({ enabled: false, server: "", topic: "", token: "", heartbeatSeconds: 60, showQuery: true, showInputs: true, format: "json", contextWindow: 0 })
  // contextWindow: tokens, 0 off; negative is off too, and it is clamped
  expect(options({ screen: { contextWindow: 200000 } }).screen.contextWindow).toBe(200000)
  expect(options({ screen: { contextWindow: "1000000" } }).screen.contextWindow).toBe(1000000)
  expect(options({ screen: { contextWindow: -5 } }).screen.contextWindow).toBe(0)
  expect(options({ screen: { contextWindow: "wide" } }).screen.contextWindow).toBe(0)
  expect(options({ screen: { contextWindow: 1e12 } }).screen.contextWindow).toBe(10_000_000)
  expect(options({ screen: { enabled: true, topic: "t" } }).screen.format).toBe("json") // the default: structured
  expect(options({ screen: { enabled: true, topic: "t", format: "text" } }).screen.format).toBe("text")
  expect(options({ screen: { enabled: true, topic: "t", format: "bogus" } }).screen.format).toBe("json")
  const c = ctx("anthropic", { options: { channels: [], screen: { enabled: true, topic: "" } } })
  onRequest(aUser, c)
  expect(c.state.notify).toBeUndefined()
  await exchange("anthropic", aUser, aFinal, { options: { channels: [], enabled: false, screen: { enabled: true, topic: "t" } } })
  expect(calls).toHaveLength(0)
})

test("status screen: start, tool, resume, tool, resume, done on the topic", async () => {
  const o = scrOpts()
  await exchange("anthropic", aUser, aBash, { options: o, query: "fix the test in turn.mjs" })
  let b = scrCalls()
  expect(calls[0].url).toBe(SCR)
  expect(b[0]).toMatchObject({ topic: "magpie-claude-status", title: "▶ Claude Code · magpie-plugins", priority: 2, tags: ["arrow_forward"] })
  expect(b[0].message).toBe("Model: claude-opus\n\nfix the test in turn.mjs")
  expect(b[1]).toMatchObject({ topic: "magpie-claude-status", title: "🔧 Bash · magpie-plugins", message: "npm test", priority: 2, tags: ["wrench"] })
  clock += 4_000
  await exchange("anthropic", aResult, aReadUse, { options: o })
  b = scrCalls()
  expect(b[2]).toMatchObject({ title: "💭 thinking · magpie-plugins", message: "Bash · 4 s", tags: ["thought_balloon"] })
  expect(b[3]).toMatchObject({ title: "🔧 Read · magpie-plugins", message: "/home/ted/code/magpie-plugins/turn.mjs", tags: ["wrench"] })
  clock += 2_000
  await exchange("anthropic", aResult, aFinal, { options: o })
  b = scrCalls()
  expect(b[4]).toMatchObject({ title: "💭 thinking · magpie-plugins", message: "Read · 2 s" })
  expect(b[5].title).toBe("✅ Claude Code done · magpie-plugins")
  expect(b[5].message).toContain("took 6 s")
  expect(b[5]).toMatchObject({ topic: "magpie-claude-status", priority: 3, tags: ["white_check_mark"] })
  expect(calls.every((c) => c.url === SCR)).toBe(true)
  expect(b).toHaveLength(6) // a 6 s turn: the closing push is gated by minMinutes, the screen is not
})

test("status screen: several tools in one reply, and same-name calls, in one event", async () => {
  const o = scrOpts()
  const multi = { type: "message", role: "assistant", stop_reason: "tool_use", content: [
    { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
    { type: "tool_use", id: "t2", name: "Bash", input: { command: "pwd" } },
    { type: "tool_use", id: "t3", name: "Read", input: { file_path: "a.txt" } },
  ] }
  await exchange("anthropic", aUser, multi, { options: o, query: "look around" })
  clock += 3_000
  await exchange("anthropic", aResult, aFinal, { options: o })
  const b = scrCalls()
  expect(b[1].title).toBe("🔧 Bash + Read ×3 · magpie-plugins")
  expect(b[1].message).toBe("Bash: ls\nBash: pwd\nRead: a.txt")
  expect(b[2].message).toBe("Bash + Bash + Read · 3 s")
  // two calls of the same tool
  reset(() => clock, fakeTimers); calls = []
  const two = { ...multi, content: [multi.content[0], multi.content[1]] }
  await exchange("anthropic", aUser, two, { options: o, query: "look around" })
  expect(scrCalls()[1].title).toBe("🔧 Bash ×2 · magpie-plugins")
  expect(scrCalls()[1].message).toBe("ls\npwd")
})

test("status screen: showQuery and showInputs off keep words and tool inputs out", async () => {
  const o = scrOpts({ showQuery: false, showInputs: false })
  await exchange("anthropic", aUser, aBash, { options: o, query: "secret question" })
  const b = scrCalls()
  expect(b[0].message).not.toContain("secret question")
  expect(b[0].message).toBe("Model: claude-opus")
  expect(b[1]).toMatchObject({ title: "🔧 Bash · magpie-plugins", message: "" })
})

test("status screen: server falls back to the first ntfy channel's, then ntfy.sh; token and lang are used", async () => {
  // a usable ntfy channel with a server: the screen posts there, its own topic
  await exchange("anthropic", aUser, aFinal, { options: { channels: [{ type: "ntfy", topic: "chan", server: "https://ntfy.example.com/" }], screen: { enabled: true, topic: "scr", heartbeatSeconds: 0 } }, query: "hi" })
  expect(calls.map((c) => c.url)).toEqual(["https://ntfy.example.com", "https://ntfy.example.com"])
  expect(scrCalls().map((m) => m.topic)).toEqual(["scr", "scr"])
  // no channel: ntfy.sh; the screen's own token signs it
  reset(() => clock, fakeTimers); calls = []
  await exchange("anthropic", aUser, aFinal, { options: { channels: [], screen: { enabled: true, topic: "scr", token: "tk", heartbeatSeconds: 0, server: "http://n:1" } }, query: "hi" })
  expect(calls[0].url).toBe("http://n:1")
  expect(calls[0].init.headers.authorization).toBe("Bearer tk")
  reset(() => clock, fakeTimers); calls = []
  await exchange("anthropic", aUser, aFinal, { options: { channels: [], screen: { enabled: true, topic: "scr", heartbeatSeconds: 0 } }, query: "hi" })
  expect(calls[0].url).toBe("https://ntfy.sh")
  // lang zh: the screen's own words
  reset(() => clock, fakeTimers); calls = []
  await exchange("anthropic", aUser, aBash, { options: scrOpts({}), query: "修一下测试" })
  await exchange("anthropic", aResult, aFinal, { options: { ...scrOpts({}), lang: "zh" } })
  expect(scrCalls().map((m) => m.title)).toEqual(["▶ Claude Code · magpie-plugins", "🔧 Bash · magpie-plugins", "💭 继续思考 · magpie-plugins", "✅ Claude Code 完成 · magpie-plugins"])
  expect(scrCalls()[2].message).toBe("Bash · 0 秒")
})

test("status screen and channels: the closing push still goes to the channels only", async () => {
  const o = { minMinutes: 0, channels: [ntfy], screen: { enabled: true, topic: "scr", server: SCR, heartbeatSeconds: 0 } }
  await exchange("anthropic", aUser, aFinal, { options: o, query: "hi" })
  expect(scrCalls().map((m) => m.topic)).toEqual(["scr", "t-123", "scr"]) // start, the push, the screen's done
  expect(JSON.parse(calls[1].body).title).toBe("✅ Claude Code done · magpie-plugins")
})

test("status screen: heartbeat every N seconds while the turn is quiet, stopped when it ends", async () => {
  const o = scrOpts({ heartbeatSeconds: 30 })
  await exchange("anthropic", aUser, aBash, { options: o, query: "fix the test" })
  expect(calls).toHaveLength(2) // start + tool
  await wait(29_000)
  expect(calls).toHaveLength(2)
  await wait(1_000)
  expect(calls).toHaveLength(3)
  const beat = scrCalls()[2]
  expect(beat.tags).toEqual(["stopwatch"])
  expect(beat.title).toContain("running · 30 s")
  expect(beat.message).toContain("Tool: Bash")
  expect(beat.message).toContain("fix the test")
  await wait(30_000)
  expect(calls).toHaveLength(4)
  expect(scrCalls()[3].title).toContain("running · 1 min")
  // the turn ends: the heartbeat stops with it
  await exchange("anthropic", aResult, aFinal, { options: o })
  const n = calls.length
  expect(n).toBe(6) // resume + done
  await wait(120_000)
  expect(calls).toHaveLength(n)
})

test("status screen: a failure stops the heartbeat, holds, then sends failed", async () => {
  const o = scrOpts({ heartbeatSeconds: 30 })
  await exchange("anthropic", aUser, aBash, { options: o, query: "fix the test" })
  expect(calls).toHaveLength(2)
  clock += 60_000
  await exchange("anthropic", aResult, null, { options: o, success: false })
  const n = calls.length // the resume, then the failure held
  await wait(59_000)
  expect(calls).toHaveLength(n)
  await wait(1_000)
  expect(calls).toHaveLength(n + 1)
  const failed = scrCalls().at(-1)
  expect(failed.title).toBe("❌ Claude Code failed · magpie-plugins")
  expect(failed.message).toContain("took 1 min")
  expect(failed).toMatchObject({ priority: 4, tags: ["x"] })
  await wait(120_000)
  expect(calls).toHaveLength(n + 1)
})

test("status screen on a gateway: caller.agent and caller.via, allOrigins, agents match the caller", async () => {
  const gw = { origin: "gateway-key", agent: "magpie", caller: { agent: "claude", name: "Claude Code", via: ["xinhe-pc", "study-pc"] } }
  const gwOpts = (extra = {}) => ({ ...scrOpts(), allOrigins: true, ...extra })
  await exchange("anthropic", aUser, aBash, { ...gw, options: gwOpts(), query: "fix the test" })
  const b = scrCalls()
  expect(b[0].title).toBe("▶ Claude Code · magpie-plugins")
  expect(b[0].message).toBe("Model: claude-opus\nFrom: xinhe-pc → study-pc\n\nfix the test")
  expect(b[1]).toMatchObject({ title: "🔧 Bash · magpie-plugins", message: "npm test" })
  // allOrigins off: a gateway-key request is left alone
  calls = []
  await exchange("anthropic", aUser, aFinal, { ...gw, session: "s-x", options: scrOpts() })
  expect(calls).toHaveLength(0)
  // the agents list matches the caller's agent, not the relaying "magpie"
  await exchange("anthropic", aUser, aFinal, { ...gw, session: "s-y", options: gwOpts({ agents: ["claude"] }) })
  expect(calls.length).toBeGreaterThan(0)
  expect(scrCalls().map((m) => m.title)).toEqual(["▶ Claude Code · magpie-plugins", "✅ Claude Code done · magpie-plugins"])
  calls = []
  await exchange("anthropic", aUser, aFinal, { ...gw, session: "s-z", options: gwOpts({ agents: ["codex"] }) })
  expect(calls).toHaveLength(0)
})

test("status screen: waiting for background agents, once per pause", async () => {
  const o = scrOpts()
  await send1("agent-1-main", { options: o, query: "research the repo" })
  minutes(1)
  await send1("agent-3-launched", { options: o })
  let b = scrCalls()
  expect(b.at(-1).title).toBe("⏳ waiting for background agents · magpie-plugins")
  expect(b.at(-1).message).toBe("background agents: 1")
  expect(b.at(-1).tags).toEqual(["hourglass_flowing_sand"])
  expect(b.filter((m) => m.tags?.[0] === "hourglass_flowing_sand")).toHaveLength(1)
  // the agent's notification ends the wait; the main turn finishes
  await send1("agent-4-notified", { options: o })
  b = scrCalls()
  expect(b.at(-1).title).toBe("✅ Claude Code done · magpie-plugins")
  expect(b.at(-1).message).toContain("took 1 min")
})

test("status screen: a new message from the user mid-turn starts its events over", async () => {
  const o = scrOpts()
  await exchange("anthropic", aUser, aBash, { options: o, query: "first question" })
  clock += 5_000
  await exchange("anthropic", aUser, aBash, { options: o, query: "second question" })
  const b = scrCalls()
  expect(b[2].title).toBe("▶ Claude Code · magpie-plugins")
  expect(b[2].message).toContain("second question")
  expect(b[2].message).not.toContain("first question")
  expect(b[3].title).toBe("🔧 Bash · magpie-plugins")
})

test("status screen: a subagent's steps never reach the screen", async () => {
  const o = scrOpts()
  await send1("agent-1-main", { options: o, query: "research the repo" })
  const before = calls.length
  const sub = fx("agent-2-subagent")
  await exchange("anthropic", sub.body, sub.reply, { session: sub.session, options: o })
  expect(calls).toHaveLength(before) // the subagent's own start/tool/done: nothing
})

test("screen.mjs renders ntfy messages and reads its options", () => {
  const msg = { event: "message", time: 1700000000, title: "▶ Claude Code · proj", message: "line one\n\nline two", priority: 2, tags: ["arrow_forward"] }
  const out = formatMessage(msg, { color: false })
  expect(out).toMatch(/^\[\d\d:\d\d:\d\d\] • ▶ Claude Code · proj\n  line one\n\n  line two$/)
  expect(formatMessage({ event: "keepalive" }, { color: false })).toBe("")
  expect(formatMessage({ event: "open" }, { color: false })).toBe("")
  expect(formatMessage({ event: "message", title: "T", message: "B", priority: 4 }, { color: false })).toMatch(/▲ T\n  B$/)
  expect(formatMessage({ event: "message", title: "T", message: "B", priority: 5 }, { color: false })).toMatch(/‼ T\n  B$/)
  expect(formatMessage(msg, { color: false, raw: true }).split("\n")[0]).toBe(JSON.stringify(msg))
  expect(formatMessage(msg, { color: true })).toContain("\x1b[")
  const o = parseArgs(["--server", "http://n:1/", "--topic", "scr", "--token", "tk", "--poll", "--raw"], {})
  expect(o).toMatchObject({ server: "http://n:1", topic: "scr", token: "tk", poll: true, raw: true })
  expect(parseArgs([], { NTFY_SERVER: "http://env", NTFY_TOPIC: "t", NTFY_TOKEN: "k" })).toMatchObject({ server: "http://env", topic: "t", token: "k" })
  expect(parseArgs(["mytopic"], {}).topic).toBe("mytopic")
  expect(() => parseArgs(["--nope"], {})).toThrow()
})

// ---- structured events (screen.format "json", the default) ----
test("status screen: structured events by default: the message is the event as JSON", async () => {
  const o = scrJson()
  await exchange("anthropic", aUser, aBash, { options: o, query: "fix the test" })
  clock += 4_000
  await exchange("anthropic", aResult, aReadUse, { options: o })
  clock += 2_000
  await exchange("anthropic", aResult, aFinal, { options: o })
  const env = scrCalls()
  const ev = payloads()
  expect(env).toHaveLength(6)
  // the ntfy envelope stays human-readable (title, priority, tags); the message is the event
  expect(env[1]).toMatchObject({ topic: "magpie-claude-status", title: "🔧 Bash · magpie-plugins", priority: 2, tags: ["wrench"] })
  const base = { v: 1, agent: "claude", agentName: "Claude Code", model: "claude-opus", project: "magpie-plugins", cwd: "/home/ted/code/magpie-plugins", via: [], session: "sess-1" }
  expect(ev[0]).toMatchObject({ ...base, kind: "start", seq: 1, time: 1_000_000, query: "fix the test", title: "▶ Claude Code · magpie-plugins", text: "Model: claude-opus\n\nfix the test" })
  expect(typeof ev[0].turn).toBe("string")
  expect(ev[1]).toMatchObject({ ...base, kind: "tool", seq: 2, time: 1_000_000, turn: ev[0].turn, tools: ["Bash"], count: 1, calls: [{ name: "Bash", brief: "npm test" }], title: "🔧 Bash · magpie-plugins", text: "npm test" })
  expect(ev[2]).toMatchObject({ kind: "resume", seq: 3, time: 1_004_000, tool: "Bash", tools: ["Bash"], elapsedMs: 4_000, seconds: 4, title: "💭 thinking · magpie-plugins", text: "Bash · 4 s" })
  expect(ev[3]).toMatchObject({ kind: "tool", seq: 4, tools: ["Read"], calls: [{ name: "Read", brief: "/home/ted/code/magpie-plugins/turn.mjs" }] })
  expect(ev[4]).toMatchObject({ kind: "resume", seq: 5, elapsedMs: 2_000, seconds: 2, tool: "Read" })
  expect(ev[5]).toMatchObject({ ...base, kind: "done", seq: 6, time: 1_006_000, ok: true, elapsedMs: 6_000, seconds: 6, title: "✅ Claude Code done · magpie-plugins", text: "took 6 s\nModel: claude-opus" })
  expect(ev.every((e) => e.turn === ev[0].turn)).toBe(true) // one turn id for every event of the turn
  expect(ev.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6])
  expect(env[5]).toMatchObject({ priority: 3, tags: ["white_check_mark"] })
  // a new message from the user starts a new turn id and seq
  await exchange("anthropic", aUser, aFinal, { options: o, query: "next question" })
  const ev2 = payloads().slice(6)
  expect(ev2[0]).toMatchObject({ kind: "start", seq: 1, query: "next question" })
  expect(ev2[0].turn).not.toBe(ev[0].turn)
})

test("status screen: structured events carry heartbeat state, failure, privacy switches and via", async () => {
  // heartbeat: state and tool; query only with showQuery
  const o = scrJson({ heartbeatSeconds: 30 })
  await exchange("anthropic", aUser, aBash, { options: o, query: "fix the test" })
  await wait(30_000)
  const hb = payloads().at(-1)
  expect(hb).toMatchObject({ kind: "heartbeat", seq: 3, state: "tool", tool: "Bash", elapsedMs: 30_000, seconds: 30, query: "fix the test", title: "⏱ running · 30 s · magpie-plugins" })
  expect(hb.text).toContain("Tool: Bash")
  // showQuery / showInputs off: no query, empty briefs, still structured
  reset(() => clock, fakeTimers); calls = []
  await exchange("anthropic", aUser, aBash, { options: scrJson({ showQuery: false, showInputs: false }), query: "secret question" })
  const [s, t] = payloads()
  expect(s.query).toBeUndefined()
  expect(s.text).not.toContain("secret question")
  expect(t).toMatchObject({ kind: "tool", tools: ["Bash"], count: 1, calls: [{ name: "Bash", brief: "" }], text: "" })
  // failure: ok false, held out failureHoldSeconds, then sent; heartbeat state while a tool runs
  reset(() => clock, fakeTimers); calls = []
  await exchange("anthropic", aUser, aBash, { options: scrJson(), query: "fix the test" })
  clock += 60_000
  await exchange("anthropic", aResult, null, { options: scrJson(), success: false })
  await wait(60_000)
  const f = payloads().at(-1)
  expect(f).toMatchObject({ kind: "failed", ok: false, elapsedMs: 60_000, seconds: 60, title: "❌ Claude Code failed · magpie-plugins" })
  expect(f.text).toContain("took 1 min")
  // while waiting for background agents: state "waiting"
  reset(() => clock, fakeTimers); calls = []
  const bgOpts = scrJson({ heartbeatSeconds: 30 })
  await send1("agent-1-main", { options: bgOpts, query: "research the repo" })
  minutes(1)
  await send1("agent-3-launched", { options: bgOpts })
  const w = payloads().at(-1)
  expect(w).toMatchObject({ kind: "waiting", background: 1, title: "⏳ waiting for background agents · magpie-plugins" })
  await wait(30_000)
  expect(payloads().at(-1)).toMatchObject({ kind: "heartbeat", state: "waiting" })
  expect(payloads().at(-1).tool).toBeUndefined()
  // on a gateway: via is the list of computers; the agent is the caller's
  reset(() => clock, fakeTimers); calls = []
  const gw = { origin: "gateway-key", agent: "magpie", caller: { agent: "claude", via: ["xinhe-pc", "study-pc"] } }
  await exchange("anthropic", aUser, aBash, { ...gw, options: { ...scrJson(), allOrigins: true }, query: "fix the test" })
  const g = payloads()
  expect(g[0]).toMatchObject({ kind: "start", agent: "claude", agentName: "Claude Code", via: ["xinhe-pc", "study-pc"] })
  expect(g[0].text).toContain("From: xinhe-pc → study-pc")
})

test("status screen: two Claude Code sessions at once keep their own turn, seq, project and heartbeat", async () => {
  const o = scrJson({ heartbeatSeconds: 30 })
  const A = (extra = {}) => ctx("anthropic", { session: "sess-A", cwd: "/work/proj-a", options: o, ...extra })
  const B = (extra = {}) => ctx("anthropic", { session: "sess-B", cwd: "/work/proj-b", options: o, ...extra })
  const step = async (c, body, reply) => { onRequest(body, c); onResponse(reply, c); await settled() }
  const bUser = { ...aUser, messages: [{ role: "user", content: "refactor the api" }] }
  const bResult = { ...bUser, messages: [...bUser.messages, { role: "assistant", content: aReadUse.content }, { role: "user", content: [{ type: "tool_result", tool_use_id: "t2", content: "ok" }] }] }
  // A opens and asks for Bash, then B opens and asks for Read, before A's tool returns
  await step(A({ query: "task A" }), aUser, aBash)
  await step(B({ query: "task B" }), bUser, aReadUse)
  let ev = payloads()
  expect(ev).toHaveLength(4)
  const [a0, a1, b0, b1] = ev
  expect(a0).toMatchObject({ kind: "start", seq: 1, session: "sess-A", project: "proj-a", query: "task A", title: "▶ Claude Code · proj-a" })
  expect(b0).toMatchObject({ kind: "start", seq: 1, session: "sess-B", project: "proj-b", query: "task B", title: "▶ Claude Code · proj-b" })
  expect(a1).toMatchObject({ kind: "tool", seq: 2, turn: a0.turn, tools: ["Bash"], title: "🔧 Bash · proj-a" })
  expect(b1).toMatchObject({ kind: "tool", seq: 2, turn: b0.turn, tools: ["Read"], title: "🔧 Read · proj-b" })
  expect(a0.turn).not.toBe(b0.turn)
  // both beat, each on its own turn
  await wait(30_000)
  ev = payloads().slice(4)
  expect(ev).toHaveLength(2)
  expect(ev.find((e) => e.turn === a0.turn)).toMatchObject({ kind: "heartbeat", seq: 3, state: "tool", tool: "Bash", session: "sess-A", project: "proj-a", title: "⏱ running · 30 s · proj-a" })
  expect(ev.find((e) => e.turn === b0.turn)).toMatchObject({ kind: "heartbeat", seq: 3, state: "tool", tool: "Read", session: "sess-B", project: "proj-b", title: "⏱ running · 30 s · proj-b" })
  // B finishes while A keeps running
  await step(B(), bResult, aFinal)
  ev = payloads()
  expect(ev.slice(-2)).toMatchObject([
    { kind: "resume", seq: 4, turn: b0.turn, tool: "Read" },
    { kind: "done", seq: 5, turn: b0.turn, ok: true, session: "sess-B", project: "proj-b", title: "✅ Claude Code done · proj-b" },
  ])
  // B's heartbeat stopped; A's goes on alone
  const n = ev.length
  await wait(30_000)
  ev = payloads()
  expect(ev).toHaveLength(n + 1)
  expect(ev.at(-1)).toMatchObject({ kind: "heartbeat", seq: 4, turn: a0.turn, state: "tool", tool: "Bash", elapsedMs: 60_000, seconds: 60, session: "sess-A" })
  // A finishes too, in its own seq
  clock += 1_000
  await step(A(), aResult, aFinal)
  ev = payloads().slice(-2)
  expect(ev).toMatchObject([
    { kind: "resume", seq: 5, turn: a0.turn, session: "sess-A" },
    { kind: "done", seq: 6, turn: a0.turn, ok: true, elapsedMs: 61_000, session: "sess-A", project: "proj-a", title: "✅ Claude Code done · proj-a" },
  ])
  // no event of one turn ever carries the other's session or project
  const all = payloads()
  expect(all.filter((e) => e.turn === a0.turn).every((e) => e.session === "sess-A" && e.project === "proj-a")).toBe(true)
  expect(all.filter((e) => e.turn === b0.turn).every((e) => e.session === "sess-B" && e.project === "proj-b")).toBe(true)
  const done = all.length
  await wait(120_000)
  expect(payloads()).toHaveLength(done) // nothing beats after both ended
})

test("screen.mjs tags concurrent turns so interleaved sessions stay apart", () => {
  const ev = (kind, turn, project, seq, at = 0) => ({
    v: 1, kind, seq, time: 1_700_000_000_000 + at, turn, session: `s-${turn}`, project, agentName: "Claude Code", agent: "claude",
    title: `${kind} ${turn}`, text: kind,
  })
  const msg = (p) => ({ id: `${p.turn}-${p.seq}`, time: 1_700_000_000, event: "message", topic: "scr", title: p.title, message: JSON.stringify(p), priority: 2, tags: [] })
  const r = createRenderer({ color: false })
  const lines = [
    r(msg(ev("start", "aaaa", "proj-a", 1))), // alone: no tag
    r(msg(ev("start", "bbbb", "proj-b", 1))), // two open now: tagged
    r(msg(ev("tool", "aaaa", "proj-a", 2))),
    r(msg(ev("tool", "bbbb", "proj-b", 2))),
    r(msg(ev("done", "bbbb", "proj-b", 3))), // tagged, then closed
    r(msg(ev("tool", "aaaa", "proj-a", 3))), // alone again: untagged
  ]
  expect(lines[0]).not.toContain("[proj-a#aaaa]")
  expect(lines[1]).toMatch(/• \[proj-b#bbbb\] start bbbb/)
  expect(lines[2]).toMatch(/• \[proj-a#aaaa\] tool aaaa/)
  expect(lines[3]).toMatch(/• \[proj-b#bbbb\] tool bbbb/)
  expect(lines[4]).toMatch(/• \[proj-b#bbbb\] done bbbb/)
  expect(lines[5]).not.toContain("[proj-a#aaaa]")
  // color on: the tag is colored per turn; --json leaves the event as it is
  const rc = createRenderer({ color: true })
  rc(msg(ev("start", "aaaa", "proj-a", 1)))
  expect(rc(msg(ev("start", "bbbb", "proj-b", 1)))).toMatch(/\x1b\[3[1-6]m\[proj-b#bbbb\]\x1b\[0m \x1b\[1mstart bbbb/)
  const rj = createRenderer({ color: false, json: true })
  rj(msg(ev("start", "aaaa", "proj-a", 1)))
  expect(JSON.parse(rj(msg(ev("start", "bbbb", "proj-b", 1)))).event.turn).toBe("bbbb")
  // a turn whose end never arrived stops counting after 15 quiet minutes
  const r2 = createRenderer({ color: false })
  r2(msg(ev("start", "old", "proj-o", 1, 0)))
  const later = r2(msg(ev("start", "new", "proj-n", 1, 16 * 60 * 1000)))
  expect(later).not.toContain("[proj-o#old]")
  expect(later).not.toContain("[proj-n#new]")
  // a plain text message passes through untouched
  expect(r("plain")).toBe("")
  expect(r({ event: "message", title: "T", message: "hello", priority: 2 })).toMatch(/• T\n  hello$/)
})

test("screen.mjs reads structured events, prints them as lines, and --json as NDJSON", () => {
  const structured = { v: 1, kind: "tool", seq: 2, turn: "t1", agent: "claude", title: "🔧 Bash", text: "npm test", tools: ["Bash"], calls: [{ name: "Bash", brief: "npm test" }] }
  const env = { id: "abc", time: 1700000000, event: "message", topic: "scr", title: "🔧 Bash", message: JSON.stringify(structured), priority: 2, tags: ["wrench"] }
  expect(parsePayload(env)).toEqual(structured)
  expect(parsePayload({ message: "plain text" })).toBeNull()
  expect(parsePayload({ message: '{"kind":"x"' })).toBeNull()
  expect(parsePayload({ message: '{"not":"an event"}' })).toBeNull()
  expect(formatMessage(env, { color: false })).toMatch(/^\[\d\d:\d\d:\d\d\] • 🔧 Bash\n  npm test$/)
  expect(JSON.parse(formatMessage(env, { color: false, json: true }))).toEqual({ id: "abc", time: 1700000000, topic: "scr", title: "🔧 Bash", priority: 2, tags: ["wrench"], event: structured })
  expect(jsonLine(env)).toBe(formatMessage(env, { color: false, json: true }))
  // a plain text message still renders, and prints as text under --json
  const plain = { id: "p", time: 1700000000, event: "message", topic: "scr", title: "T", message: "hello\nworld", priority: 3 }
  expect(formatMessage(plain, { color: false })).toMatch(/● T\n  hello\n  world$/)
  expect(JSON.parse(formatMessage(plain, { color: false, json: true }))).toMatchObject({ id: "p", message: "hello\nworld" })
  expect(formatMessage({ event: "keepalive" }, { color: false, json: true })).toBe("")
  expect(parseArgs(["--json", "-t", "x"], {}).json).toBe(true)
})

// ---- context and cache: the latest model reply's usage on every event of the turn ----
const aUsage = (reply, u) => ({ ...reply, usage: u })
const USAGE1 = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 }
const USAGE2 = { input_tokens: 10489, output_tokens: 915, cache_read_input_tokens: 158272, cache_creation_input_tokens: 256 }

test("usageOf reads the token counts of every API's reply, and nothing when it has none", () => {
  expect(usageOf(aUsage(aFinal, USAGE2), "anthropic")).toEqual({ input: 10489, output: 915, cacheRead: 158272, cacheWrite: 256 })
  expect(usageOf({ usage: { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 800 } } }, "chat")).toEqual({ input: 200, output: 50, cacheRead: 800, cacheWrite: 0 })
  expect(usageOf({ usage: { input_tokens: 1200, output_tokens: 70, input_tokens_details: { cached_tokens: 1000 } } }, "responses")).toEqual({ input: 200, output: 70, cacheRead: 1000, cacheWrite: 0 })
  expect(usageOf({ usageMetadata: { promptTokenCount: 1500, candidatesTokenCount: 33, cachedContentTokenCount: 1200 } }, "gemini")).toEqual({ input: 300, output: 33, cacheRead: 1200, cacheWrite: 0 })
  // a cached count larger than the prompt never makes the input negative
  expect(usageOf({ usage: { prompt_tokens: 100, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 150 } } }, "chat")).toEqual({ input: 0, output: 1, cacheRead: 150, cacheWrite: 0 })
  expect(usageOf(aFinal, "anthropic")).toBeNull()
  expect(usageOf({ usage: { input_tokens: 0, output_tokens: 0 } }, "anthropic")).toBeNull()
  expect(usageOf({ usage: { input_tokens: 50, output_tokens: 5 }, error: { message: "x" } }, "anthropic")).toBeNull()
  expect(usageOf(null, "anthropic")).toBeNull()
  expect(usageOf({ usage: { input_tokens: "12", output_tokens: -1 } }, "anthropic")).toEqual({ input: 12, output: 0, cacheRead: 0, cacheWrite: 0 })
})

test("status screen: context and cache fields follow the turn's latest reply", async () => {
  const o = scrJson({ heartbeatSeconds: 30, contextWindow: 1_000_000 })
  await exchange("anthropic", aUser, aUsage(aBash, USAGE1), { options: o, query: "fix the test" })
  let ev = payloads()
  // the start has had no reply yet: no context fields
  expect(ev[0]).not.toHaveProperty("contextTokens")
  expect(ev[0]).not.toHaveProperty("cacheHitPercent")
  expect(ev[0].text).not.toContain("Context:")
  expect(ev[1]).toMatchObject({
    kind: "tool", contextTokens: 1050, inputTokens: 100, outputTokens: 50, cacheReadTokens: 900, cacheWriteTokens: 0,
    cacheHitPercent: 90, contextWindow: 1_000_000, contextPercent: 0.1,
  })
  // a heartbeat while the tool runs carries the same figures in JSON and text
  await wait(30_000)
  const hb = payloads().at(-1)
  expect(hb).toMatchObject({ kind: "heartbeat", contextTokens: 1050, cacheHitPercent: 90, contextWindow: 1_000_000, contextPercent: 0.1 })
  expect(hb.text).toContain("Context: 1,050 / 1,000,000 tokens (0.1%) · Cache hit: 90%")
  // the next request's resume shows the figures before it, the done the ones its reply reported
  clock += 2_000
  await exchange("anthropic", aResult, aUsage(aFinal, USAGE2), { options: o })
  ev = payloads()
  const [resume, done] = ev.slice(-2)
  expect(resume).toMatchObject({ kind: "resume", contextTokens: 1050, cacheHitPercent: 90 })
  const last = { contextTokens: 169932, inputTokens: 10489, outputTokens: 915, cacheReadTokens: 158272, cacheWriteTokens: 256, cacheHitPercent: 93.6, contextWindow: 1_000_000, contextPercent: 17 }
  expect(done).toMatchObject({ kind: "done", ok: true, ...last })
  expect(done.text).toBe("took 32 s\nModel: claude-opus\nContext: 169,932 / 1,000,000 tokens (17%) · Cache hit: 93.6%")
  // without a window: no contextWindow / contextPercent; the text keeps the token count alone
  reset(() => clock, fakeTimers); calls = []
  await exchange("anthropic", aUser, aUsage(aBash, USAGE1), { options: scrOpts(), query: "fix the test" })
  clock += 2_000
  await exchange("anthropic", aResult, aUsage(aFinal, USAGE2), { options: scrOpts() })
  let b = scrCalls()
  expect(b[1].message).toBe("npm test") // the tool's text is still just the brief
  expect(b[3].message).toBe("took 2 s\nModel: claude-opus\nContext: 169,932 tokens · Cache hit: 93.6%")
  // the closing push to the channels carries the same line, in the push's language
  reset(() => clock, fakeTimers); calls = []
  const both = { minMinutes: 0, channels: [ntfy], screen: { enabled: true, topic: "scr", server: SCR, heartbeatSeconds: 0 } }
  await exchange("anthropic", aUser, aUsage(aFinal, USAGE2), { options: both, query: "hi" })
  const push = calls.find((c) => JSON.parse(c.body).topic === "t-123")
  expect(JSON.parse(push.body).message).toContain("Context: 169,932 tokens · Cache hit: 93.6%")
  const m = message({ agent: "claude", model: "claude-opus", cwd: "/w/p", usage: { input: 10489, output: 915, cacheRead: 158272, cacheWrite: 256 } }, 5_000, true, "", options({ lang: "zh", screen: { contextWindow: 1_000_000 } }))
  expect(m.body).toContain("上下文: 169,932 / 1,000,000 tokens (17%) · 缓存命中: 93.6%")
  // a failed turn keeps the figures of its last successful reply
  reset(() => clock, fakeTimers); calls = []
  await exchange("anthropic", aUser, aUsage(aBash, USAGE1), { options: scrJson() })
  clock += 60_000
  await exchange("anthropic", aResult, null, { options: scrJson(), success: false })
  await wait(60_000)
  expect(payloads().at(-1)).toMatchObject({ kind: "failed", ok: false, contextTokens: 1050, cacheHitPercent: 90 })
  // the other APIs' replies fill the same fields
  reset(() => clock, fakeTimers); calls = []
  const chatUser = { tools: [{}], messages: [{ role: "user", content: "hi" }] }
  const chatFinal = { choices: [{ finish_reason: "stop", message: { content: "ok" } }], usage: { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 800 } } }
  await exchange("chat", chatUser, chatFinal, { options: scrJson(), cwd: "/work/chatproj" })
  expect(payloads().at(-1)).toMatchObject({ kind: "done", contextTokens: 1050, inputTokens: 200, outputTokens: 50, cacheReadTokens: 800, cacheWriteTokens: 0, cacheHitPercent: 80 })
})

// ---- Claude Code's automatic session title (a side request without tools) ----
const titleReply = (text) => ({ type: "message", role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text }] })
// the claude 2.1.358 wording: <current_title> / <taken_title> around the same ask
const titleReq = (words, extra = "") => ({
  model: "claude-sonnet-4-5", stream: true, tools: [],
  messages: [{ role: "user", content: `<session>\n${words}\n</session>\n\n${extra}Keep technical terms and code identifiers in their original form.\nWrite the title in the predominant language of the session — a stray word or code token in another language doesn't change it, and neither does the English of these instructions.` }],
})
// captured from a real claude 2.1.358 (SDK generate_session_title control request)
const TITLE358_SYS = "You are naming a coding session so the user can pick it out of a long list of sessions. The title is a name for what the session is about, not a sentence describing the task: a short noun phrase of two to five words, in sentence case (capitalize only the first word, plus proper nouns, acronyms, and code identifiers exactly as written).\n\nReturn JSON with a single \"title\" field. Capitalize the first letter of a new title."
const title358Req = (session = "Reply OK test") => ({
  model: "anthropic/deepseek-v4.1-flash-1214", stream: true, tools: [],
  system: [
    { type: "text", text: "x-anthropic-billing-header: cc_version=2.1.358.272; cc_entrypoint=sdk-cli;" },
    { type: "text", text: "You are a Claude agent, built on Anthropic's Claude Agent SDK." },
    { type: "text", text: TITLE358_SYS },
  ],
  messages: [{ role: "user", content: [{ type: "text", text: `<tools-used-before-summary>unreadable-tools-used-before-summary</tools-used-before-summary>\n<session>\n${session}\n</session>\n\nWrite the title in the predominant language of the session — a stray word or code token in another language doesn't change it, and neither does the English of these instructions.` }] }],
})
const title358Reply = (title) => titleReply(JSON.stringify({ title }))

test("captured title requests: Claude Code's session-title side call is recognised", () => {
  for (const n of ["agent-queued-01", "agent-queued-05"]) {
    const f = fx(n)
    expect(hasTools(f.body, "anthropic")).toBe(false)
    expect(titleAsk(f.body, "anthropic")).toBe(true)
    expect(ending(f.reply, "anthropic")).toEqual({ done: true, text: "Title" })
  }
  expect(titleAsk(titleReq("继续修测试", "<current_title>\nfix tests\n</current_title>\n<taken_title>\nother\n</taken_title>\n"), "anthropic")).toBe(true)
  // the real claude 2.1.358 title request captured through the gateway
  expect(hasTools(title358Req(), "anthropic")).toBe(false)
  expect(titleAsk(title358Req(), "anthropic")).toBe(true)
  // 2.1.358 may hold the ask in the system prompt and only the session in the user message
  const sysAsk = "Keep technical terms and code identifiers in their original form.\nWrite the title in the predominant language of the session — a stray word or code token in another language doesn't change it, and neither does the English of these instructions."
  expect(titleAsk({ model: "claude-sonnet-4-5", tools: [], system: sysAsk, messages: [{ role: "user", content: "<session>\nfix the flaky test\n</session>" }] }, "anthropic")).toBe(true)
  expect(titleAsk({ model: "claude-sonnet-4-5", tools: [], system: [{ type: "text", text: sysAsk }], messages: [{ role: "user", content: [{ type: "text", text: "<session>\nhi\n</session>\n<current_title>\nold\n</current_title>" }] }] }, "anthropic")).toBe(true)
  // the session-naming system prompt alone names the title ask
  expect(titleAsk({ model: "claude-sonnet-4-5", tools: [], system: [{ type: "text", text: TITLE358_SYS }], messages: [{ role: "user", content: "<session>\nfix the flaky test\n</session>" }] }, "anthropic")).toBe(true)
  expect(titleAsk({ model: "claude-sonnet-4-5", tools: [], system: "You are a helpful assistant.", messages: [{ role: "user", content: "<session>\nhi\n</session>" }] }, "anthropic")).toBe(false)
  // not the title ask: a turn, other side calls, other protocols, tools present
  expect(titleAsk(aUser, "anthropic")).toBe(false)
  expect(titleAsk({ model: "m", messages: [{ role: "user", content: "title this" }] }, "anthropic")).toBe(false)
  expect(titleAsk({ model: "m", tools: [], messages: [{ role: "user", content: "<session>\nx\n</session>" }] }, "anthropic")).toBe(false)
  expect(titleAsk(titleReq("hi"), "chat")).toBe(false)
  expect(titleAsk({ ...titleReq("hi"), tools }, "anthropic")).toBe(false)
  expect(titleAsk(cc("agent-progress-04").body, "anthropic")).toBe(false) // progress summary
  expect(titleAsk(c330("agent-notes-04").body, "anthropic")).toBe(false) // notes-based progress summary
})

test("status screen: Claude Code's automatic session title is published, then carried by later events", async () => {
  const o = scrJson()
  const f1 = fx("agent-queued-01")
  const base = { session: f1.session, cwd: "/work/ledger", options: o }
  const cT = ctx("anthropic", base)
  const cM = ctx("anthropic", { ...base, query: "make the queue test pass" })
  onRequest(f1.body, cT) // the captured title request: opens no turn, sends nothing yet
  await settled()
  expect(payloads()).toHaveLength(0)
  onRequest(aUser, cM)
  await settled()
  expect(payloads()).toHaveLength(1)
  onResponse(titleReply('\n  "Queue test fix"  \n\nExplanation follows.'), cT)
  await settled()
  let ev = payloads()
  expect(ev).toHaveLength(2)
  expect(ev[0]).toMatchObject({ kind: "start", seq: 1, session: f1.session, project: "ledger" })
  expect("sessionTitle" in ev[0]).toBe(false)
  expect(ev[1]).toMatchObject({
    kind: "title", seq: 2, turn: ev[0].turn, session: f1.session, project: "ledger", cwd: "/work/ledger",
    agent: "claude", agentName: "Claude Code", model: "claude-opus",
    sessionTitle: "Queue test fix", title: "🏷️ Queue test fix · ledger", text: "Session title: Queue test fix",
  })
  expect(ev[1].previousTitle).toBeUndefined()
  const env = scrCalls()
  expect(env[1]).toMatchObject({ topic: "magpie-claude-status", title: "🏷️ Queue test fix · ledger", priority: 2, tags: ["label"] })
  expect(JSON.parse(env[1].message).sessionTitle).toBe("Queue test fix")
  // the tool event and everything after it carry the session title
  onResponse(aBash, cM)
  await settled()
  ev = payloads()
  expect(ev[2]).toMatchObject({ kind: "tool", seq: 3, turn: ev[0].turn, tools: ["Bash"], sessionTitle: "Queue test fix", title: "🔧 Bash · ledger" })
  // asked again, same title: nothing new
  const cT2 = ctx("anthropic", base)
  onRequest(titleReq("make the queue test pass", "<current_title>\nQueue test fix\n</current_title>\n"), cT2)
  onResponse(titleReply("Queue test fix"), cT2)
  await settled()
  expect(payloads()).toHaveLength(ev.length)
  // a different title: previousTitle, and later events say the new one
  const cT3 = ctx("anthropic", base)
  onRequest(titleReq("and show the diff too"), cT3)
  onResponse(titleReply("**Queue test fix and diff**"), cT3)
  await settled()
  ev = payloads()
  expect(ev.at(-1)).toMatchObject({
    kind: "title", seq: 4, turn: ev[0].turn, sessionTitle: "Queue test fix and diff", previousTitle: "Queue test fix",
    title: "🏷️ Queue test fix and diff · ledger", text: "Session title: Queue test fix and diff\nPrevious title: Queue test fix",
  })
  const cM2 = ctx("anthropic", base)
  clock += 1_000
  onRequest(aResult, cM2)
  onResponse(aFinal, cM2)
  await settled()
  ev = payloads()
  expect(ev.slice(-2).map((e) => e.kind)).toEqual(["resume", "done"])
  expect(ev.at(-1)).toMatchObject({ kind: "done", seq: 6, turn: ev[0].turn, sessionTitle: "Queue test fix and diff" })
})

test("status screen: the real 2.1.358 title request and its JSON reply", async () => {
  const o = scrJson()
  const base = { session: "sess-358", cwd: "/work/ledger", options: o }
  const cM = ctx("anthropic", { ...base, query: "Reply with the single word OK." })
  onRequest(aUser, cM); onResponse(aFinal, cM); await settled()
  // the side request carries the session-naming system prompt and no tools; its reply is {"title": …}
  const cT = ctx("anthropic", base)
  onRequest(title358Req(), cT)
  expect(cT.state.notify).toMatchObject({ title: { base: "s:sess-358" } })
  expect(cT.state.notify.turn).toBeUndefined()
  onResponse(title358Reply("OK test reply"), cT)
  await settled()
  let ev = payloads()
  expect(ev.map((e) => e.kind)).toEqual(["start", "done", "title"])
  expect(ev[2]).toMatchObject({
    kind: "title", seq: 3, turn: ev[0].turn, sessionTitle: "OK test reply",
    title: "🏷️ OK test reply · ledger", text: "Session title: OK test reply",
  })
  expect(ev[2].text).not.toContain("{")
  // a fenced JSON reply, and JSON with a word around it, give the same clean title
  for (const [i, raw] of ['```json\n{"title":"Fenced title"}\n```', 'Here is the title: {"title": "Wrapped title"}'].entries()) {
    const want = i === 0 ? "Fenced title" : "Wrapped title"
    const c = ctx("anthropic", base)
    onRequest(title358Req("next"), c); onResponse(titleReply(raw), c); await settled()
    ev = payloads()
    expect(ev.at(-1)).toMatchObject({ kind: "title", sessionTitle: want, previousTitle: i === 0 ? "OK test reply" : "Fenced title" })
  }
  // a JSON object with no title string falls back to the plain text cleaning; an empty one says nothing
  const count = payloads().length
  const cE = ctx("anthropic", base)
  onRequest(title358Req("empty"), cE); onResponse(titleReply('{"title":""}'), cE); await settled()
  expect(payloads()).toHaveLength(count)
})

// Claude Code 2.1.358's second naming call: a kebab-case session name, no
// tools, system "Generate a short kebab-case name (2-4 words)…", the
// conversation in <conversation>…</conversation>, reply {"name":"…"}. Captured
// from the TUI (fixtures/claude-2.1.358/session-name-01.json) right after a
// plan-mode exit was approved; Claude Code writes the name over the session's
// earlier title.
const FX358 = "claude-2.1.358"
const nameReq = fxIn(FX358, "session-name-01")
test("captured 2.1.358: the kebab-case session-name call is a title ask, and its name reply is a title", () => {
  expect(nameReq.body.tools).toEqual([])
  expect(hasTools(nameReq.body, "anthropic")).toBe(false)
  expect(titleAsk(nameReq.body, "anthropic")).toBe(true)
  expect(ending(nameReq.reply, "anthropic")).toEqual({ done: true, text: '{"name":"simple-ok-reply"}' })
  expect(cleanTitle(ending(nameReq.reply, "anthropic").text)).toBe("simple-ok-reply")
  expect(cleanTitle('```json\n{"name":"fenced-name"}\n```')).toBe("fenced-name")
  // the flagged update variant: <current_title> / <taken_title> around the same ask
  const sysUpdate = "You are naming a coding session. When <current_title> is given, the session already has that name, and the test is recognition, not polish: if the session is recognisably about that title, keep it. When in doubt, keep it. Another open session is already called what <taken_title> says. Give this one a different title, so that the user can tell the two apart."
  const upReq = (content) => ({ model: "m", tools: [], system: [{ type: "text", text: sysUpdate }], messages: [{ role: "user", content }] })
  expect(titleAsk(upReq("<current_title>\nfix tests\n</current_title>"), "anthropic")).toBe(true)
  expect(titleAsk(upReq("<taken_title>\nother session\n</taken_title>\n<conversation>\nfix tests\n</conversation>"), "anthropic")).toBe(true)
  // the update wording without any title tag, session or conversation: not a naming call
  expect(titleAsk(upReq("hello"), "anthropic")).toBe(false)
  // a kebab ask without the conversation tag, or a conversation tag without the ask: not a title call
  expect(titleAsk({ model: "m", tools: [], system: [{ type: "text", text: "Generate a short kebab-case name (2-4 words)." }], messages: [{ role: "user", content: "hello" }] }, "anthropic")).toBe(false)
  expect(titleAsk({ model: "m", tools: [], system: "You are a helpful assistant.", messages: [{ role: "user", content: "<conversation>\nhi\n</conversation>" }] }, "anthropic")).toBe(false)
  // tools present or another protocol: never the title ask
  expect(titleAsk({ ...nameReq.body, tools }, "anthropic")).toBe(false)
  expect(titleAsk(nameReq.body, "chat")).toBe(false)
})

test("status screen: the kebab-case session name renames the title and later events carry it", async () => {
  const o = scrJson()
  const base = { session: nameReq.session, cwd: "/work/ledger", options: o }
  const cM = ctx("anthropic", { ...base, query: "Reply OK." })
  onRequest(aUser, cM); onResponse(aFinal, cM); await settled()
  // the initial title, from the first naming call
  const cT0 = ctx("anthropic", base)
  onRequest(title358Req("Reply OK."), cT0); onResponse(title358Reply("Echo hi and OK reply"), cT0); await settled()
  let ev = payloads()
  expect(ev.map((e) => e.kind)).toEqual(["start", "done", "title"])
  expect(ev[2]).toMatchObject({ sessionTitle: "Echo hi and OK reply" })
  // next turn; after the plan-mode exit Claude Code asks for the kebab-case name
  clock += 5_000
  const cM2 = ctx("anthropic", { ...base, query: "proceed" })
  onRequest(aResult, cM2); await settled()
  const cT = ctx("anthropic", base)
  onRequest(nameReq.body, cT)
  expect(cT.state.notify).toMatchObject({ title: { base: `s:${nameReq.session}` } })
  expect(cT.state.notify.turn).toBeUndefined()
  onResponse(nameReq.reply, cT)
  await settled()
  ev = payloads()
  expect(ev.map((e) => e.kind)).toEqual(["start", "done", "title", "start", "title"])
  expect(ev[3]).toMatchObject({ kind: "start", seq: 1, sessionTitle: "Echo hi and OK reply" })
  expect(ev[3].turn).not.toBe(ev[0].turn)
  expect(ev[4]).toMatchObject({
    kind: "title", seq: 2, turn: ev[3].turn, session: nameReq.session, project: "ledger",
    sessionTitle: "simple-ok-reply", previousTitle: "Echo hi and OK reply",
    title: "🏷️ simple-ok-reply · ledger", text: "Session title: simple-ok-reply\nPrevious title: Echo hi and OK reply",
  })
  expect(ev[4].text).not.toContain("{")
  // the turn goes on, and its next event carries the new name
  onResponse(aBash, cM2); await settled()
  ev = payloads()
  expect(ev.map((e) => e.kind)).toEqual(["start", "done", "title", "start", "title", "tool"])
  expect(ev[5]).toMatchObject({ kind: "tool", seq: 3, turn: ev[3].turn, sessionTitle: "simple-ok-reply" })
  // asked for the same name again: nothing new is sent
  const cT2 = ctx("anthropic", base)
  onRequest(nameReq.body, cT2); onResponse(nameReq.reply, cT2); await settled()
  expect(payloads()).toHaveLength(ev.length)
})

test("status screen: a title replying after its turn ended goes out under that turn, and the next turn shows it", async () => {
  const o = { ...scrJson(), lang: "zh" }
  const cM = ctx("anthropic", { session: "sess-end", cwd: "/work/ledger", options: o, query: "quick question" })
  onRequest(aUser, cM); onResponse(aFinal, cM); await settled()
  let ev = payloads()
  expect(ev.map((e) => e.kind)).toEqual(["start", "done"])
  expect("sessionTitle" in ev[0]).toBe(false)
  const cT = ctx("anthropic", { session: "sess-end", cwd: "/work/ledger", options: o })
  onRequest(titleReq("quick question"), cT); onResponse(titleReply("快速提问"), cT); await settled()
  ev = payloads()
  expect(ev).toHaveLength(3)
  expect(ev[2]).toMatchObject({
    kind: "title", turn: ev[0].turn, seq: 3, session: "sess-end", project: "ledger",
    sessionTitle: "快速提问", title: "🏷️ 快速提问 · ledger", text: "会话标题: 快速提问",
  })
  expect(scrCalls()[2]).toMatchObject({ title: "🏷️ 快速提问 · ledger", tags: ["label"] })
  // next turn in the same session: new id, seq 1, and the start names the title
  const cM2 = ctx("anthropic", { session: "sess-end", cwd: "/work/ledger", options: o, query: "next" })
  clock += 5_000
  onRequest(aUser, cM2); onResponse(aFinal, cM2); await settled()
  const next = payloads().slice(3)
  expect(next[0]).toMatchObject({
    kind: "start", seq: 1, sessionTitle: "快速提问", title: "▶ Claude Code · ledger",
    text: "模型: claude-opus\n会话标题: 快速提问\n\nnext",
  })
  expect(next[0].turn).not.toBe(ev[0].turn)
  expect(next[1]).toMatchObject({ kind: "done", seq: 2, sessionTitle: "快速提问", title: "✅ Claude Code 完成 · ledger" })
})

test("status screen: a title that replies before its session's first turn waits for the start", async () => {
  const o = scrJson()
  const cT = ctx("anthropic", { session: "sess-early", cwd: "", options: o })
  onRequest(titleReq("hello"), cT)
  onResponse(titleReply("Greeting"), cT)
  await settled()
  expect(calls).toHaveLength(0)
  const cM = ctx("anthropic", { session: "sess-early", cwd: "/work/ledger", options: o, query: "hello" })
  onRequest(aUser, cM)
  await settled()
  const ev = payloads()
  expect(ev.map((e) => e.kind)).toEqual(["start", "title"])
  expect(ev[0]).toMatchObject({ kind: "start", seq: 1, sessionTitle: "Greeting", text: "Model: claude-opus\nSession title: Greeting\n\nhello" })
  expect(ev[1]).toMatchObject({ kind: "title", seq: 2, turn: ev[0].turn, sessionTitle: "Greeting", title: "🏷️ Greeting · ledger" })
})

test("status screen: a title request without a session id joins the one busy turn of its agent", async () => {
  const o = scrJson()
  const cM = ctx("anthropic", { session: "sess-nohdr", cwd: "/work/ledger", options: o, query: "fix" })
  onRequest(aUser, cM)
  await settled()
  const cT = ctx("anthropic", { session: "", cwd: "", options: o })
  onRequest(titleReq("fix"), cT)
  onResponse(titleReply("The fix"), cT)
  await settled()
  const ev = payloads()
  expect(ev.map((e) => e.kind)).toEqual(["start", "title"])
  expect(ev[1]).toMatchObject({ kind: "title", turn: ev[0].turn, seq: 2, session: "sess-nohdr", project: "ledger", sessionTitle: "The fix" })
})

test("status screen: showQuery off leaves the title out; failed, empty or subagent titles send nothing; long ones are cut", async () => {
  const o = scrJson({ showQuery: false })
  const cT = ctx("anthropic", { session: "sess-q", cwd: "/work/ledger", options: o })
  onRequest(titleReq("secret"), cT)
  expect(cT.state.notify).toBeUndefined()
  onResponse(titleReply("Secret title"), cT)
  const cM = ctx("anthropic", { session: "sess-q", cwd: "/work/ledger", options: o, query: "secret" })
  onRequest(aUser, cM); onResponse(aFinal, cM); await settled()
  let ev = payloads()
  expect(ev.map((e) => e.kind)).toEqual(["start", "done"])
  expect(ev.every((e) => !("sessionTitle" in e))).toBe(true)
  expect(ev[0].text).not.toContain("Session title")
  // with the screen on: a failed reply, an empty reply and a subagent's session send nothing
  reset(() => clock, fakeTimers); calls = []
  const o2 = scrJson()
  const cM2 = ctx("anthropic", { session: "sess-t", cwd: "/work/ledger", options: o2 })
  onRequest(aUser, cM2); await settled()
  const fail = ctx("anthropic", { session: "sess-t", cwd: "/work/ledger", options: o2 })
  onRequest(titleReq("x"), fail); onResponse(null, { ...fail, success: false }); await settled()
  const empty = ctx("anthropic", { session: "sess-t", cwd: "/work/ledger", options: o2 })
  onRequest(titleReq("x"), empty); onResponse(titleReply("  \n  "), empty); await settled()
  const sub = ctx("anthropic", { session: "sess-t", cwd: "/work/ledger", options: o2, kind: "subagent" })
  onRequest(titleReq("x"), sub)
  expect(sub.state.notify).toBeUndefined()
  expect(payloads().map((e) => e.kind)).toEqual(["start"])
  // a long title is cut to 120 characters (… at the end)
  const cL = ctx("anthropic", { session: "sess-t", cwd: "/work/ledger", options: o2 })
  onRequest(titleReq("x"), cL); onResponse(titleReply("x".repeat(150)), cL); await settled()
  expect(payloads().at(-1)).toMatchObject({ kind: "title", seq: 2, sessionTitle: `${"x".repeat(119)}…` })
})

test("title cache: a title found under agent+folder follows the session id to later turns and pushes", async () => {
  const o = { minMinutes: 0, cooldownSeconds: 0, channels: [ntfy], screen: { enabled: true, topic: "scr", server: SCR, heartbeatSeconds: 0, format: "json" } }
  // the first request has no session id: its turn is keyed by agent + folder
  const first = ctx("anthropic", { session: "", cwd: "/work/ledger", options: o, query: "fix the tests" })
  onRequest(aUser, first); onResponse(aFinal, first); await settled()
  // the title request carries the session id and joins that anonymous turn
  const t = ctx("anthropic", { session: "sess-late", cwd: "", options: o })
  onRequest(titleReq("fix the tests"), t); onResponse(titleReply("Fix the ledger tests"), t); await settled()
  // the next request carries the session id: a new base, same session, cached title
  const second = ctx("anthropic", { session: "sess-late", cwd: "/work/ledger", options: o, query: "next" })
  onRequest(aUser, second); onResponse(aFinal, second); await settled()
  const scr = scrCalls().filter((m) => m.topic === "scr").map((m) => JSON.parse(m.message))
  expect(scr.filter((e) => e.kind === "start").at(-1)).toMatchObject({ sessionTitle: "Fix the ledger tests", project: "ledger", session: "sess-late" })
  expect(scr.filter((e) => e.kind === "done").at(-1)).toMatchObject({ sessionTitle: "Fix the ledger tests", project: "ledger" })
  const push = scrCalls().filter((m) => m.topic === "t-123").at(-1)
  expect(push.message).toContain("Session title: Fix the ledger tests")
  // push events keep both project and session title for downstream parsers
  const turn = { base: "s:sess-late", session: "sess-late", agent: "claude", model: "claude-opus", cwd: "/work/ledger" }
  const done = message(turn, 5_000, true, "", options({ channels: [ntfy] }))
  expect(done.body).toContain("Session title: Fix the ledger tests")
  expect(done.event).toMatchObject({ kind: "done", project: "ledger", sessionTitle: "Fix the ledger tests", seconds: 5 })
  const stopped = interruptedMessage(turn, 5_000, options({ channels: [ntfy], lang: "zh" }), "tool")
  expect(stopped.body).toContain("会话标题: Fix the ledger tests")
  expect(stopped.event).toMatchObject({ kind: "interrupted", project: "ledger", sessionTitle: "Fix the ledger tests", by: "tool" })
})

test("a Claude Code title request without the screen changes nothing", async () => {
  const f = fx("agent-queued-01")
  const c = await exchange("anthropic", f.body, f.reply, { session: f.session })
  expect(c.state.notify).toBeUndefined()
  expect(calls).toHaveLength(0)
})

test("screen.mjs: a title event never opens a turn and is tagged only beside another open turn", () => {
  const ev = (kind, turn, project, seq, at = 0) => ({ v: 1, kind, seq, time: 1_700_000_000_000 + at, turn, session: `s-${turn}`, project, agentName: "Claude Code", agent: "claude", title: `${kind} ${turn}`, text: kind })
  const msg = (p) => ({ id: `${p.turn}-${p.seq}-${p.kind}`, time: 1_700_000_000, event: "message", topic: "scr", title: p.title, message: JSON.stringify(p), priority: 2, tags: [] })
  const r = createRenderer({ color: false })
  // a title for a turn that is not open opens nothing and is not tagged
  expect(r(msg(ev("title", "aaaa", "proj-a", 4)))).not.toContain("[proj-a#aaaa]")
  expect(r(msg(ev("title", "aaaa", "proj-a", 5)))).toMatch(/• title aaaa\n/)
  expect(r(msg(ev("start", "bbbb", "proj-b", 1)))).not.toContain("[proj-b#bbbb]") // aaaa did not stay open
  r(msg(ev("start", "cccc", "proj-c", 1)))
  // a title for an open turn while two are open is tagged
  expect(r(msg(ev("title", "bbbb", "proj-b", 2)))).toMatch(/• \[proj-b#bbbb\] title bbbb\n/)
  // a title for a closed turn beside an open one is tagged with its own turn
  expect(r(msg(ev("title", "zzzz", "proj-z", 1)))).toMatch(/• \[proj-z#zzzz\] title zzzz\n/)
  // back to one open turn: its title is untagged, and closing it ends the turn
  r(msg(ev("done", "cccc", "proj-c", 3)))
  expect(r(msg(ev("title", "bbbb", "proj-b", 3)))).not.toContain("[proj-b#bbbb]")
  r(msg(ev("done", "bbbb", "proj-b", 4)))
  expect(r(msg(ev("title", "aaaa", "proj-a", 6)))).not.toContain("[proj-a#aaaa]") // closed and alone
  // --json output is untouched
  const rj = createRenderer({ color: false, json: true })
  rj(msg(ev("start", "aaaa", "proj-a", 1)))
  expect(JSON.parse(rj(msg(ev("title", "aaaa", "proj-a", 2)))).event.kind).toBe("title")
})

test("titles.mjs: cleanTitle reads every reply shape; the title book is bounded and prunes", () => {
  expect(cleanTitle('  "Queue test fix"  ')).toBe("Queue test fix")
  expect(cleanTitle("\nFirst line\nmore\n")).toBe("First line")
  expect(cleanTitle("**Bold title**")).toBe("Bold title")
  expect(cleanTitle("Title: Widget cleanup")).toBe("Widget cleanup")
  expect(cleanTitle('```json\n{"title":"Fenced title"}\n```')).toBe("Fenced title")
  expect(cleanTitle('Here: {"title": "Wrapped"} done')).toBe("Wrapped")
  expect(cleanTitle('{"title":""}')).toBe("")
  // the kebab-case session name reply of claude 2.1.358
  expect(cleanTitle('{"name":"simple-ok-reply"}')).toBe("simple-ok-reply")
  expect(cleanTitle('```json\n{"name":"notify-gateway-lcd-simulator"}\n```')).toBe("notify-gateway-lcd-simulator")
  expect(cleanTitle('{"name":""}')).toBe("")
  expect(cleanTitle("  \n ")).toBe("")
  expect(cleanTitle("x".repeat(150))).toBe(`${"x".repeat(119)}…`)

  const book = createTitleBook({ limit: 2, stale: 1000 })
  expect(book.title("a")).toBe("")
  expect(book.remember("a", "One", 10)).toBe("")
  expect(book.remember("a", "One", 20)).toBeNull() // the same title again: nothing new
  expect(book.title("a")).toBe("One")
  expect(book.remember("a", "Two", 30)).toBe("One")
  book.defer("a", "Two", "One", 30)
  expect(book.takePending("a")).toEqual({ text: "Two", prev: "One", at: 30 })
  expect(book.takePending("a")).toBeUndefined()
  book.rememberEnded({ base: "a", nested: false, id: "t1" }, 40)
  book.rememberEnded({ base: "a", nested: true, id: "t2" }, 41)
  expect(book.endedTurn("a")).toMatchObject({ id: "t1" })
  book.remember("b", "B", 50)
  book.remember("c", "C", 60) // limit 2: the oldest, a, goes
  expect(book.title("a")).toBe("")
  expect(book.title("b")).toBe("B")
  book.prune(1100) // stale: everything untouched for over 1000 ms goes
  expect(book.title("b")).toBe("")
  expect(book.title("c")).toBe("")
  expect(book.endedTurn("a")).toBeUndefined()
  book.remember("d", "D", 2000)
  book.clear()
  expect(book.title("d")).toBe("")
  // titles are also indexed by session id, so a base change keeps the title
  expect(book.remember("a:claude|/work/x", "Across bases", 10, "sess-x")).toBe("")
  expect(book.title("s:sess-x", "sess-x")).toBe("Across bases")
  expect(book.remember("s:sess-x", "Across bases", 20, "sess-x")).toBeNull()
  book.defer("a:claude|/work/x", "Held", "", 30, "sess-y")
  expect(book.takePending("s:sess-y", "sess-y")).toEqual({ text: "Held", prev: "", at: 30 })
  expect(book.takePending("a:claude|/work/x")).toBeUndefined()
})


test("troubleshooting log records turn, send success and send failure", async () => {
  clearLogs()
  await exchange("anthropic", aUser, aToolUse)
  minutes(4)
  await exchange("anthropic", aResult, aFinal)
  let rows = entriesSince(0)
  expect(rows.some((e) => e.area === "turn" && e.message.includes("回合结束：完成"))).toBe(true)
  expect(rows.some((e) => e.area === "send" && e.message.includes("发送成功"))).toBe(true)
  clearLogs()
  answer = () => new Response("nope", { status: 500, statusText: "Server Error" })
  await exchange("anthropic", aUser, aToolUse, { session: "sess-2" })
  minutes(4)
  await exchange("anthropic", aResult, aToolUse, { session: "sess-2" })
  await exchange("anthropic", aResult, aFinal, { session: "sess-2" })
  rows = entriesSince(0)
  expect(rows.some((e) => e.level === "error" && e.area === "send" && e.message.includes("发送失败"))).toBe(true)
})
