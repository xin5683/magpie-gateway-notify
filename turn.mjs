// Reading a request and a reply in each API's own shape (ctx.protocol:
// chat, responses, anthropic, gemini): does the request open a new turn
// (the user typed something, rather than a tool result going back), and
// does the reply end it (the model answered without asking for a tool).

const isObj = (v) => v !== null && typeof v === "object"
const lastUser = (body) => Array.isArray(body?.messages) ? body.messages.at(-1) : undefined
// the text parts of a content value (a string or an array of parts); a tool
// result is never the conversation's own text
const texts = (c) => typeof c === "string" ? [c]
  : Array.isArray(c) ? c.flatMap((p) => typeof p === "string" ? [p] : isObj(p) && typeof p.text === "string" && p.type !== "tool_result" ? [p.text] : [])
  : []
const holds = (c, needles) => texts(c).some((t) => needles.some((n) => t.includes(n)))
const resultTexts = (c) => Array.isArray(c) ? c.flatMap((p) => isObj(p) && p.type === "tool_result" ? texts(p.content) : []) : []
const codexMeta = (body) => isObj(body?.client_metadata) ? body.client_metadata : {}

// Codex's own blocks, sent with role "user" (from the codex binary). Its
// first user message is always <environment_context>, the same for every
// conversation in a folder, a subagent's too.
const CODEX_CONTEXT = ["<environment_context>", "<user_instructions>", "# AGENTS.md instructions", "<INSTRUCTIONS>", "<subagent_notification>",
  "<turn_aborted>", "<user_shell_command>", "<skill>", "<model_switch>", "<personality_spec>", "<collaboration_mode>", "<apps_instructions>"]
const codexContext = (c) => { const t = texts(c); return t.length > 0 && t.every((x) => CODEX_CONTEXT.some((p) => afterLeadTags(x).startsWith(p))) }

// tools: the request offers the model tools. Side calls an agent makes on
// its own (a title, a topic, a quota probe) usually offer none, and must
// neither open nor close a turn.
export function hasTools(body, protocol) {
  if (!isObj(body)) return false
  if (protocol === "gemini") return Array.isArray(body.tools) && body.tools.some((t) => isObj(t) && Object.keys(t).length)
  return Array.isArray(body.tools) && body.tools.length > 0
}

// opensTurn: the newest input is the user's own words, not a tool's result.
export function opensTurn(body, protocol) {
  if (!isObj(body)) return false
  switch (protocol) {
    case "responses": {
      if (typeof body.input === "string") return body.input.trim() !== ""
      if (!Array.isArray(body.input)) return false
      const last = body.input.at(-1)
      if (!isObj(last)) return false
      if (last.type != null && last.type !== "message") return false
      // Codex sends some blocks of its own as user messages (a subagent's
      // notification, the environment), and after a compaction the summary
      return last.role === "user" && !codexContext(last.content) && !holds(last.content, [CODEX_SUMMARY])
    }
    case "anthropic": {
      const last = Array.isArray(body.messages) ? body.messages.at(-1) : undefined
      if (!isObj(last) || last.role !== "user") return false
      if (notificationOnly(body, protocol)) return false
      if (typeof last.content === "string") return true
      return Array.isArray(last.content) && !last.content.some((p) => isObj(p) && p.type === "tool_result")
    }
    case "gemini": {
      const last = Array.isArray(body.contents) ? body.contents.at(-1) : undefined
      if (!isObj(last) || (last.role != null && last.role !== "user")) return false
      return Array.isArray(last.parts) && !last.parts.some((p) => isObj(p) && p.functionResponse)
    }
    default: { // chat
      const last = Array.isArray(body.messages) ? body.messages.at(-1) : undefined
      return isObj(last) && last.role === "user"
    }
  }
}

// ending: what a reply says about the turn.
//   { done: true, text }   the model answered and asks for nothing more
//   { done: false }        it asked for a tool, was cut short, or can't be read
export function ending(reply, protocol) {
  if (!isObj(reply) || reply.error) return { done: false }
  switch (protocol) {
    case "responses": {
      if (reply.status != null && reply.status !== "completed") return { done: false }
      if (!Array.isArray(reply.output)) return { done: false }
      if (reply.output.some((i) => isObj(i) && typeof i.type === "string" && i.type.endsWith("_call"))) return { done: false }
      const text = reply.output
        .filter((i) => isObj(i) && i.type === "message" && Array.isArray(i.content))
        .flatMap((i) => i.content.filter((c) => isObj(c) && typeof c.text === "string" && c.type !== "reasoning").map((c) => c.text))
        .join("\n")
      return { done: true, text }
    }
    case "anthropic": {
      if (reply.type === "error") return { done: false }
      if (reply.stop_reason != null && !["end_turn", "stop_sequence"].includes(reply.stop_reason)) return { done: false }
      const parts = Array.isArray(reply.content) ? reply.content : []
      if (parts.some((p) => isObj(p) && (p.type === "tool_use" || p.type === "server_tool_use"))) return { done: false }
      return { done: true, text: parts.filter((p) => isObj(p) && p.type === "text").map((p) => p.text).join("\n") }
    }
    case "gemini": {
      const c = Array.isArray(reply.candidates) ? reply.candidates[0] : undefined
      if (!isObj(c)) return { done: false }
      if (c.finishReason != null && c.finishReason !== "STOP") return { done: false }
      const parts = Array.isArray(c.content?.parts) ? c.content.parts : []
      if (parts.some((p) => isObj(p) && p.functionCall)) return { done: false }
      return { done: true, text: parts.filter((p) => isObj(p) && typeof p.text === "string" && p.thought !== true).map((p) => p.text).join("\n") }
    }
    default: { // chat
      const choice = Array.isArray(reply.choices) ? reply.choices[0] : undefined
      if (!isObj(choice)) return { done: false }
      if (choice.finish_reason != null && choice.finish_reason !== "stop") return { done: false }
      const m = isObj(choice.message) ? choice.message : {}
      if ((Array.isArray(m.tool_calls) && m.tool_calls.length) || m.function_call) return { done: false }
      return { done: true, text: typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((p) => p?.text ?? "").join("") : "" }
    }
  }
}

// firstWords: what tells two conversations in one session apart (an agent
// and the subagents it starts), and stays the same on every request of one
// conversation: Codex's thread id (client_metadata.thread_id) when it sends
// one, else the text of the conversation's first user message (for Codex,
// the first one that isn't its own block). Only text is read: cache markers
// and other per-request fields move around. "" when there is nothing.
export function firstWords(body, protocol) {
  if (!isObj(body)) return ""
  const text = (c) => typeof c === "string" ? c
    : Array.isArray(c) ? c.map((p) => typeof p === "string" ? p : isObj(p) && typeof p.text === "string" && p.type !== "tool_result" ? p.text : "").join("\n")
    : ""
  switch (protocol) {
    case "responses": {
      const thread = codexMeta(body).thread_id
      if (typeof thread === "string" && thread) return `codex thread ${thread}`
      if (typeof body.input === "string") return body.input
      if (!Array.isArray(body.input)) return ""
      const first = body.input.find((i) => isObj(i) && (i.type == null || i.type === "message") && i.role === "user" && !codexContext(i.content))
      return first ? text(first.content) : ""
    }
    case "gemini": {
      const first = Array.isArray(body.contents) ? body.contents.find((c) => isObj(c) && (c.role == null || c.role === "user")) : undefined
      return first && Array.isArray(first.parts) ? first.parts.map((p) => isObj(p) && typeof p.text === "string" ? p.text : "").join("\n") : ""
    }
    default: { // anthropic and chat
      const first = Array.isArray(body.messages) ? body.messages.find((m) => isObj(m) && m.role === "user") : undefined
      return first ? text(first.content) : ""
    }
  }
}

// Compaction. When an agent runs out of context it asks the model for a
// summary, then goes on in a conversation that starts from that summary.
// Both requests were captured from the real claude 2.1.316 (the fixtures in
// fixtures/), which is why these look inside every text part rather than at
// the start of one:
//   Claude Code: the conversation's own messages and tools, and a last user
//     message whose text holds the summary instructions after a
//     "CRITICAL: Respond with TEXT ONLY…" preamble (merged into the last
//     tool_result's message when compaction is automatic). The binary carries
//     several wordings, picked by a server flag: CLAUDE_COMPACT. The reply is
//     plain text and end_turn, which reads like a finished turn. It then goes
//     on with a first user message that holds CLAUDE_CONTINUED, either as the
//     whole string or as one text part after <system-reminder> blocks.
//   Codex: local compaction sends no tools; remote compaction ends its input
//     with a compaction_trigger item. Either asks with CODEX_COMPACT. It goes
//     on with a compaction item in its input, or a user message holding
//     CODEX_SUMMARY. (From openai/codex's source; not captured.)
const CLAUDE_COMPACT = [
  "Your task is to create a detailed summary of the conversation so far",
  "Your task is to create a detailed summary of the RECENT portion of the conversation",
  "Your task is to create a detailed summary of this conversation",
  "Summarize the transcript inside <summary></summary> tags",
]
const CLAUDE_CONTINUED = "This session is being continued from a previous conversation"
const CODEX_COMPACT = ["You are performing a CONTEXT CHECKPOINT COMPACTION"]
const CODEX_SUMMARY = "Another language model started to solve this problem"

// compacting: the request asks for the summary; it neither opens nor closes a turn
export function compacting(body, protocol) {
  if (!isObj(body)) return false
  if (protocol === "responses") {
    if (!Array.isArray(body.input)) return false
    const last = body.input.at(-1)
    if (isObj(last) && last.type === "compaction_trigger") return true
    const user = body.input.findLast((i) => isObj(i) && (i.type == null || i.type === "message") && i.role === "user")
    return !!user && holds(user.content, CODEX_COMPACT)
  }
  if (protocol === "gemini") return false
  const user = Array.isArray(body.messages) ? body.messages.findLast((m) => isObj(m) && m.role === "user") : undefined
  return !!user && holds(user.content, CLAUDE_COMPACT)
}

// continued: the conversation starts from a compaction summary
export function continued(body, protocol) {
  if (!isObj(body)) return false
  if (protocol === "responses") {
    if (!Array.isArray(body.input)) return false
    return body.input.some((i) => isObj(i) && (i.type === "compaction" || i.type === "compaction_summary"
      || ((i.type == null || i.type === "message") && i.role === "user" && holds(i.content, [CODEX_SUMMARY]))))
  }
  if (protocol === "gemini") return false
  const first = Array.isArray(body.messages) ? body.messages.find((m) => isObj(m) && m.role === "user") : undefined
  return !!first && holds(first.content, [CLAUDE_CONTINUED])
}

// Claude Code 2.1.318+ keeps a one-line progress label for each running
// subagent (anthropics/claude-code#86879; off with
// CLAUDE_CODE_DISABLE_AGENT_PROGRESS_SUMMARIES): about every 30 seconds it
// forks the subagent's transcript, tools and all, and asks with PROGRESS as
// the newest user text, folded into the last user message (beside its
// tool_result, or into the first message while the first tool runs). The
// reply is plain text and end_turn, which reads like the subagent's end
// (captured from the real claude 2.1.325, fixtures/claude-2.1.325). A
// server flag can pick a writer that is sent short notes instead, with no
// tools: hasTools already leaves that one out.
const PROGRESS = "Describe your most recent action in 3-5 words"

// progressSummary: the request asks for a subagent's progress label; it
// neither opens nor closes a turn, and leaves the subagent's own turn alone
export function progressSummary(body, protocol) {
  if (protocol !== "anthropic") return false
  const last = lastUser(body)
  if (!isObj(last) || last.role !== "user") return false
  const t = texts(last.content)
  return t.length > 0 && afterLeadTags(t.at(-1)).startsWith(PROGRESS)
}

// A front end in front of the gateway (the ACP bridge) can put a tag of its
// own ahead of the user text, e.g. <acp ...>m001</acp>\n. Claude Code's side
// calls keep their wording right after it; below they are matched on the
// text after any such leading tag. A tag-less message is left untouched.
export const LEAD_TAG = /^(?:\s*<acp\b[^>]*>[\s\S]*?<\/acp>)+/
export const afterLeadTags = (t) => t.trimStart().replace(LEAD_TAG, "").trimStart()

// Claude Code's session recap (shown when you come back after being away,
// and the /recap command): it forks the conversation, tools and all, with
// this prompt as the newest user message, and shows the reply as a
// one-line recap. It carries none of the user's words, so it neither opens
// nor closes a turn. From the claude binary (2.1.259): both the automatic
// away summary and /recap send it through the same generator.
const RECAP = "The user stepped away and is coming back. Recap in under 40 words"

// recap: the request asks for a session recap; it neither opens nor closes
// a turn, and leaves a turn already open alone
export function recap(body, protocol) {
  if (protocol !== "anthropic") return false
  const last = lastUser(body)
  if (!isObj(last) || last.role !== "user") return false
  const t = texts(last.content)
  return t.length > 0 && afterLeadTags(t.at(-1)).startsWith(RECAP)
}

// Claude Code's session title. It names a conversation when the first
// message goes out, and asks again as the conversation moves on, in a side
// request to the small fast model with no tools: one user message holding
// the user's own words inside <session>…</session>, then the ask. Captured
// from claude 2.1.316 (fixtures/claude-2.1.316/agent-queued-01.json and
// -05.json):
//   <session>
//   fix the failing test
//   </session>
//
//   Write the title in the predominant language of the session — a stray
//   word or code token in another language doesn't change it, and neither
//   does the English of these instructions.
// The claude 2.1.358 binary keeps that ask and adds <current_title> (the
// title the session already has) and <taken_title> (another open session's
// title) blocks, the "When <current_title> is given…" update ask and the
// "Keep technical terms and code identifiers in their original form." line.
// A real 2.1.358 title request (SDK mode, the generate_session_title control
// request) carries a system prompt that begins "You are naming a coding
// session so the user can pick it out of a long list of sessions." and ends
// "Return JSON with a single \"title\" field."; its user message holds the
// session inside <session>…</session> (after a <tools-used-before-summary>
// line) followed by the same ask; its reply is a message with end_turn whose
// text is {"title":"…"}.
// 2.1.358 also has a second naming call (fixtures/claude-2.1.358/
// session-name-01.json, captured from the TUI when plan mode is left): no
// tools, a system prompt beginning "Generate a short kebab-case name (2-4
// words)", the conversation inside <conversation>…</conversation> and a
// reply of {"name":"…"}; Claude Code writes that name over the session's
// title.
const TITLE_ASK = "Write the title in the predominant language of the session"
const TITLE_NAMING = "You are naming a coding session"
const TITLE_KEBAB = "Generate a short kebab-case name"
const TITLE_UPDATE = "When <current_title> is given"
const TITLE_TAKEN = "Another open session is already called what <taken_title> says"
const TITLE_SESSION = /<session>[\s\S]*<\/session>/
const TITLE_CONVO = /<conversation>[\s\S]*<\/conversation>/
// the title the session already has, and another open session's title
const TITLE_TAGS = [/<current_title>[\s\S]*<\/current_title>/, /<taken_title>[\s\S]*<\/taken_title>/]

// the system prompt's text: a string or an array of text parts
const systemText = (body) => !isObj(body) ? ""
  : typeof body.system === "string" ? body.system
  : Array.isArray(body.system) ? body.system.map((p) => typeof p === "string" ? p : isObj(p) && typeof p.text === "string" ? p.text : "").join("\n")
  : ""
// the text of every message, whatever its role
const messageText = (body) => !isObj(body) || !Array.isArray(body.messages) ? ""
  : body.messages.map((m) => isObj(m) ? texts(m.content).join("\n") : "").join("\n")

// titleAsk: the request asks Claude Code's model for the session's title;
// it neither opens nor closes a turn (it has no tools, as progressSummary
// and recap don't). The first title and the update carry the ask and/or the
// <session> / <current_title> / <taken_title> tags; the kebab-case name
// carries its own system prompt and <conversation>.
export function titleAsk(body, protocol) {
  if (protocol !== "anthropic" || hasTools(body, protocol)) return false
  const sys = systemText(body)
  const said = messageText(body)
  if (sys.includes(TITLE_KEBAB) && TITLE_CONVO.test(said)) return true
  if (!said.trim()) return false
  const all = sys ? `${sys}\n${said}` : said
  const tagged = TITLE_TAGS.some((re) => re.test(all))
  const marked = all.includes(TITLE_ASK) || all.includes(TITLE_NAMING) || all.includes(TITLE_UPDATE) || all.includes(TITLE_TAKEN)
  if (!marked && !tagged) return false
  return tagged || TITLE_SESSION.test(all) || TITLE_CONVO.test(all)
}

// Claude Code's background agents. The Agent tool can return at once ("Async
// agent launched successfully"), and the Workflow tool always does ("Workflow
// launched in background"): LAUNCHED, by the tool that answers so. SendMessage
// to an agent that has stopped resumes it in the background: its result is
// JSON with "resumedAgentId" (RESUMED; left out when the call waits for the
// agent and its report comes back in the result instead). The main
// conversation may then end its turn while the agents work. When one stops,
// Claude Code resumes the main conversation with a user message that is only
// a notification (NOTIFICATION, wrapping a <task-notification>), not the
// user's words. Background Bash commands notify the same way but don't hold
// the turn: a dev server never stops.
const LAUNCHED = { Agent: "Async agent launched successfully", Task: "Async agent launched successfully", Workflow: "Workflow launched in background" }
const NOTIFICATION = "[SYSTEM NOTIFICATION - NOT USER INPUT]"
const RESUMED = /"resumedAgentId"\s*:\s*"([^"\\]+)"/
const AGENT_ID = /^agentId:\s*([\w-]+)/m
// A "completed" notification that says the agent will notify again (from the
// claude binary, both captured): it stopped with background work of its own
// still running, or messages sent to it came too late and it is being resumed
// with them. Either way the turn isn't over yet.
const INTERIM = [
  "This agent stopped with background work of its own still running",
  "The agent is being resumed with them and will notify again",
]

// notificationOnly: the newest user message is Claude Code's notification
// that a background task stopped, with nothing the user typed. Other
// <system-reminder> blocks may ride along (a captured one carries
// <tools-used-before-summary> as a text part of its own).
const REMINDER_ONLY = /^\s*(?:<system-reminder>[\s\S]*?<\/system-reminder>\s*)+$/
const isNotification = (x) => { const t = afterLeadTags(x); return t.includes(NOTIFICATION) || t.startsWith("<task-notification>") }
export function notificationOnly(body, protocol) {
  if (protocol !== "anthropic") return false
  const last = lastUser(body)
  if (!isObj(last) || last.role !== "user") return false
  const t = texts(last.content)
  return t.some(isNotification) && !resultTexts(last.content).length && t.every((x) => isNotification(x) || REMINDER_ONLY.test(afterLeadTags(x)))
}

// background: the background agents the newest user message launched (the
// tool_use_id of each "launched" result of an Agent, Task or Workflow call,
// or "resumed" result of a SendMessage call, the previous reply made), the
// agent id each of those names (agents: tool_use_id -> agent id), and the id
// each notification that says a task has stopped names: its <tool-use-id>,
// or its <task-id> (the agent id) when it has none. A notification is left
// out while "running"; one whose <note> says the agent will notify again
// (INTERIM) goes in interim instead of stopped. The notification of an agent
// that resumed on its own carries only its <task-id>, and one resumed by
// SendMessage carries that call's tool-use id (both captured); a tool-use id
// names one run, so an older run's notification can't end a newer one. A
// notification that arrives while the main conversation is still working
// rides inside a tool_result (as captured), so tool results are read too. Ids, not counts: a retried request carries the same launch again,
// and the same agent may notify more than once.
export function background(body, protocol) {
  const none = { launched: [], stopped: [], interim: [], agents: {} }
  if (protocol !== "anthropic" || !Array.isArray(body?.messages)) return none
  const last = body.messages.at(-1)
  if (!isObj(last) || last.role !== "user") return none
  const prev = body.messages.at(-2)
  const calls = new Map(isObj(prev) && prev.role === "assistant" && Array.isArray(prev.content)
    ? prev.content.filter((p) => isObj(p) && p.type === "tool_use" && (Object.hasOwn(LAUNCHED, p.name) || p.name === "SendMessage")).map((p) => [p.id, p.name]) : [])
  const launched = [], agents = {}
  for (const p of Array.isArray(last.content) ? last.content : []) {
    if (!isObj(p) || p.type !== "tool_result" || !calls.has(p.tool_use_id) || p.is_error) continue
    const t = texts(p.content), name = calls.get(p.tool_use_id)
    const agent = name === "SendMessage" ? t.map((x) => x.match(RESUMED)?.[1]).find(Boolean)
      : t.some((x) => x.includes(LAUNCHED[name])) ? t.map((x) => x.match(AGENT_ID)?.[1]).find(Boolean) ?? "" : undefined
    if (agent === undefined) continue
    launched.push(p.tool_use_id)
    if (agent) agents[p.tool_use_id] = agent
  }
  const stopped = [], interim = []
  for (const t of [...texts(last.content), ...resultTexts(last.content)]) for (const m of t.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
    const status = m[1].match(/<status>\s*(\w+)\s*<\/status>/)?.[1]
    if (!status || status === "running") continue
    const id = m[1].match(/<tool-use-id>\s*([^<\s]+)\s*<\/tool-use-id>/)?.[1] ?? m[1].match(/<task-id>\s*([^<\s]+)\s*<\/task-id>/)?.[1]
    if (!id) continue
    // only the <note> says it's interim: <result> is the agent's own text,
    // unescaped, and may quote the same words
    const note = m[1].match(/<note>([\s\S]*?)<\/note>/)?.[1] ?? ""
    ;(INTERIM.some((s) => note.includes(s)) ? interim : stopped).push(id)
  }
  return { launched, stopped: [...new Set(stopped)], interim: [...new Set(interim)], agents }
}

// toolCalls: the tools a reply asks to run, in the order it asks for them:
// [{ name, input }], input the arguments object ({} when they can't be
// read). Empty when the reply asks for none. A tool result going back is a
// request, not a reply, so nothing here reads one.
export function toolCalls(reply, protocol) {
  if (!isObj(reply) || reply.error) return []
  const args = (v) => {
    if (isObj(v)) return v
    if (typeof v === "string") { try { const o = JSON.parse(v); return isObj(o) ? o : {} } catch { return {} } }
    return {}
  }
  switch (protocol) {
    case "responses": {
      if (!Array.isArray(reply.output)) return []
      const out = []
      for (const i of reply.output) {
        if (!isObj(i) || typeof i.type !== "string") continue
        if (i.type === "function_call") out.push({ name: String(i.name ?? ""), input: args(i.arguments) })
        else if (i.type === "custom_tool_call") out.push({ name: String(i.name ?? ""), input: typeof i.input === "string" ? { input: i.input } : args(i.input) })
        else if (i.type === "local_shell_call") { const a = isObj(i.action) ? i.action : {}; out.push({ name: "shell", input: { command: Array.isArray(a.command) ? a.command.join(" ") : a.command ?? i.command ?? "" } }) }
        else if (i.type.endsWith("_call")) out.push({ name: String(i.name ?? i.type.slice(0, -5)), input: args(i.arguments ?? i.input ?? i.action) })
      }
      return out
    }
    case "anthropic": {
      const parts = Array.isArray(reply.content) ? reply.content : []
      return parts.filter((p) => isObj(p) && (p.type === "tool_use" || p.type === "server_tool_use")).map((p) => ({ name: String(p.name ?? ""), input: args(p.input) }))
    }
    case "gemini": {
      const c = Array.isArray(reply.candidates) ? reply.candidates[0] : undefined
      const parts = Array.isArray(c?.content?.parts) ? c.content.parts : []
      return parts.filter((p) => isObj(p) && isObj(p.functionCall)).map((p) => ({ name: String(p.functionCall.name ?? ""), input: args(p.functionCall.args) }))
    }
    default: { // chat
      const choice = Array.isArray(reply.choices) ? reply.choices[0] : undefined
      const m = isObj(choice?.message) ? choice.message : {}
      const out = []
      if (Array.isArray(m.tool_calls)) for (const tc of m.tool_calls) {
        if (!isObj(tc)) continue
        const fn = isObj(tc.function) ? tc.function : tc
        out.push({ name: String(fn.name ?? ""), input: args(fn.arguments ?? fn.input) })
      }
      if (isObj(m.function_call)) out.push({ name: String(m.function_call.name ?? ""), input: args(m.function_call.arguments) })
      return out
    }
  }
}

// toolBrief: one line of what a tool call is about, for a status screen:
// the command of a Bash call, the file of a Read, the pattern of a Grep,
// the description of an Agent; any other tool its first telling string
// field, else its arguments as JSON. Cut to max characters (… at the end).
// "" for a call that says nothing (an empty argument object).
export function toolBrief(name, input, max = 120) {
  const o = isObj(input) ? input : {}
  const str = (k) => {
    const v = o[k]
    if (typeof v === "string") return v.trim()
    if (Array.isArray(v) && v.length && v.every((x) => typeof x === "string")) return v.join(" ").trim()
    return ""
  }
  const pick = (...keys) => { for (const k of keys) { const s = str(k); if (s) return s } return "" }
  let s = ""
  switch (String(name ?? "").toLowerCase()) {
    case "bash": case "shell": case "local_shell": s = pick("command"); break
    case "read": case "write": case "edit": case "multiedit": case "notebookedit": case "notebookread": s = pick("file_path", "notebook_path", "path"); break
    case "glob": case "grep": s = pick("pattern"); break
    case "webfetch": s = pick("url"); break
    case "websearch": s = pick("query"); break
    case "task": case "agent": s = pick("description"); break
    case "skill": s = pick("skill", "name"); break
    case "sendmessage": s = pick("to", "summary"); break
  }
  if (!s) s = pick("command", "file_path", "notebook_path", "path", "pattern", "url", "query", "description", "prompt", "skill", "to", "name", "text")
  if (!s) { try { const j = JSON.stringify(o); s = j === "{}" ? "" : j } catch { s = "" } }
  s = s.replace(/\s+/g, " ").trim()
  if (max > 0 && s.length > max) s = `${s.slice(0, max - 1)}…`
  return s
}

// usageOf: the token counts a reply reports, in one shape for all four APIs:
// { input, output, cacheRead, cacheWrite } (non-negative integers). input is
// the prompt tokens sent fresh (uncached): Anthropic reports it so already;
// OpenAI's and Gemini's prompt counts include the cached ones, which are
// taken out. null when the reply reports no usage.
export function usageOf(reply, protocol) {
  if (!isObj(reply) || reply.error) return null
  const n = (v) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? Math.round(x) : 0 }
  const u = (v) => isObj(v) ? v : {}
  let input = 0, output = 0, cacheRead = 0, cacheWrite = 0
  if (protocol === "anthropic") {
    const x = u(reply.usage)
    input = n(x.input_tokens); output = n(x.output_tokens)
    cacheRead = n(x.cache_read_input_tokens); cacheWrite = n(x.cache_creation_input_tokens)
  } else if (protocol === "gemini") {
    const x = u(reply.usageMetadata)
    const prompt = n(x.promptTokenCount)
    cacheRead = n(x.cachedContentTokenCount)
    input = Math.max(0, prompt - cacheRead); output = n(x.candidatesTokenCount)
  } else if (protocol === "responses") {
    const x = u(reply.usage)
    const prompt = n(x.input_tokens)
    cacheRead = n(u(x.input_tokens_details).cached_tokens)
    input = Math.max(0, prompt - cacheRead); output = n(x.output_tokens)
  } else { // chat
    const x = u(reply.usage)
    const prompt = n(x.prompt_tokens)
    cacheRead = n(u(x.prompt_tokens_details).cached_tokens)
    input = Math.max(0, prompt - cacheRead); output = n(x.completion_tokens)
  }
  return input + output + cacheRead + cacheWrite ? { input, output, cacheRead, cacheWrite } : null
}

// subagent: the request says itself that a subagent sends it. Codex marks
// the threads it starts in client_metadata: x-openai-subagent names the kind
// (collab_spawn for spawn_agent, memory_consolidation, compact, review) and
// spawned ones carry parent_thread_id. These are nested even when the parent
// has already stopped, except /review, which you start and wait for.
// Claude Code says nothing of the kind; parentActive works it out.
export function subagent(body, protocol) {
  if (protocol !== "responses") return false
  const m = codexMeta(body), kind = m["x-openai-subagent"]
  return kind ? kind !== "review" : !!(m.parent_thread_id || m["x-codex-parent-thread-id"])
}
