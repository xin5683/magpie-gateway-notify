// The Feishu (Lark) custom robot's push as an interactive card, card JSON
// 2.0: the robot's webhook takes it at the top level of the body,
// { msg_type: "interactive", card }. The header names the task — the
// project folder — and its color and icon carry the push's state: green
// done, red failed, orange interrupted or a sign-in warning. The body has
// the agent, the duration and the model as tiles, plus the start of the
// reply in a foldable panel. Everything is plain_text, so a reply can't
// inject card markdown, and the whole card stays far below the robot's
// 20 KB limit: the reply is cut to maxTextLength (2000 at most) before it
// gets here.

// state -> header color and icon (tokens from the official icon library)
const STATUS = {
  done: { template: "green", token: "done_outlined" },
  failed: { template: "red", token: "error-hollow_filled" },
  warning: { template: "orange", token: "warning_outlined" },
}

// the title starts with the emoji the other channels show (✅ / ❌ / ⚠️ / ⏹);
// the header icon says the same, so it's left out here
const plain = (s) => String(s ?? "").replace(/^[^\p{L}\p{N}]+/u, "")

function status(m) {
  const kind = m?.event?.kind
  if (kind === "interrupted" || kind === "signed-out" || kind === "ending" || m?.tag === "warning") return "warning"
  return kind === "failed" || (kind == null && !m?.ok) ? "failed" : "done"
}

// one metric tile: a small grey label above a large value
function tile(f) {
  const label = String(f.label)
  return {
    tag: "column",
    width: "weighted",
    weight: 1,
    background_style: "grey-100",
    padding: "8px",
    vertical_spacing: "2px",
    elements: [
      { tag: "div", text: { tag: "plain_text", content: label.charAt(0).toUpperCase() + label.slice(1), text_size: "notation", text_color: "grey", text_align: "center" } },
      { tag: "div", text: { tag: "plain_text", content: String(f.value), text_size: "heading", text_align: "center", lines: 1 } },
    ],
  }
}

// the panel's chrome, in the message's own language
const LABELS = {
  en: { reply: "Reply" },
  zh: { reply: "回复" },
}

// the start of the reply: a collapsible panel, expanded at first (the push
// exists to show it) but foldable when long. plain_text inside, so a reply
// can't inject card markdown.
function replyPanel(m) {
  return {
    tag: "collapsible_panel",
    expanded: true,
    vertical_spacing: "4px",
    padding: "8px",
    header: {
      title: { tag: "plain_text", content: (LABELS[m.lang] ?? LABELS.en).reply },
      icon: { tag: "standard_icon", token: "down-small-ccm_outlined", color: "grey", size: "16px 16px" },
      icon_position: "right",
      icon_expanded_angle: -180,
      padding: "0px",
    },
    border: { color: "grey", corner_radius: "8px" },
    elements: [{ tag: "div", text: { tag: "plain_text", content: String(m.excerpt), text_color: "grey" } }],
  }
}

export function card(m) {
  const s = STATUS[status(m)]
  const fields = (Array.isArray(m?.fields) ? m.fields : []).filter((f) => f && f.label && f.value).slice(0, 3)
  const elements = []
  if (fields.length) {
    elements.push({ tag: "column_set", flex_mode: "stretch", horizontal_spacing: "8px", columns: fields.map(tile) })
  } else if (m?.body) {
    // a message with no fields (a sign-in push): its text is the body
    elements.push({ tag: "div", text: { tag: "plain_text", content: String(m.body) } })
  }
  if (m?.excerpt) elements.push(replyPanel(m))
  // the task, named by its folder; the fallback keeps a push that carries no
  // project (or one that isn't a turn) readable
  const title = m?.event?.project ? String(m.event.project) : plain(m?.title) || String(m?.title ?? "")
  return {
    schema: "2.0",
    config: { update_multi: true, width_mode: "default" },
    header: {
      title: { tag: "plain_text", content: title },
      template: s.template,
      icon: { tag: "standard_icon", token: s.token, color: s.template },
    },
    body: { direction: "vertical", padding: "12px", vertical_spacing: "8px", elements },
  }
}
