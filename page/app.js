// Notify's page: the plugin's options, edited without touching a file.
// Everything is drawn from the saved options and written back whole, so a
// field this page doesn't know (a webhook's headers, a Gotify channel's
// extras) is kept as it was.
(function () {
  "use strict"
  var t = window.NotifyI18n.t
  var root = document.getElementById("root")
  var SERVICE = !!(window.magpie && window.magpie.__notifyService)

  var DEFAULTS = { enabled: true, channels: [], minMinutes: 3, cooldownSeconds: 30, errors: true, interrupts: true, agents: [], allOrigins: false, includeText: false, accounts: true, lang: "en", port: 3499 }
  // the status screen's options, nested under "screen"
  var SCREEN = { enabled: false, server: "", topic: "", token: "", heartbeatSeconds: 60, showQuery: true, showInputs: true, format: "json", contextWindow: 0 }
  var FORMATS = [["json", "JSON (structured)"], ["text", "Text (readable everywhere)"]]
  // kind -> { name, fields: [key, label, kind, required] }
  var KINDS = {
    ntfy: { name: "ntfy", fields: [["topic", "Topic", "text", 1], ["server", "Server", "text"], ["token", "Token", "secret"], ["priority", "Priority", "number"]] },
    bark: { name: "Bark", fields: [["key", "Key", "secret", 1], ["server", "Server", "text"], ["group", "Group", "text"], ["sound", "Sound", "text"]] },
    gotify: { name: "Gotify", fields: [["server", "Server", "text", 1], ["token", "Token", "secret", 1], ["priority", "Priority", "number"]] },
    serverchan: { name: "Server酱", fields: [["key", "Key", "secret", 1]] },
    feishu: { name: "Feishu", fields: [["webhook", "Webhook URL", "secret", 1], ["secret", "Secret", "secret"]] },
    dingtalk: { name: "DingTalk", fields: [["webhook", "Webhook URL", "secret", 1], ["secret", "Secret", "secret"]] },
    wecom: { name: "WeCom", fields: [["webhook", "Webhook URL", "secret", 1]] },
    telegram: { name: "Telegram", fields: [["token", "Token", "secret", 1], ["chatId", "Chat ID", "text", 1]] },
    webhook: { name: "Custom webhook", fields: [["url", "Webhook URL", "text", 1]] }
  }
  var LANGS = [["en", "English"], ["zh", "中文"]]

  var saved = null // the options as the plugin has them
  var draft = null // what the page shows
  var note = ["", false]
  var busy = false
  var openMenu = null

  function el(tag, cls, text) {
    var n = document.createElement(tag)
    if (cls) n.className = cls
    if (text != null) n.textContent = text
    return n
  }
  var same = function (a, b) { return JSON.stringify(a) === JSON.stringify(b) }
  var dirty = function () { return !same(draft, saved) }
  function fill(o) {
    var r = Object.assign({}, DEFAULTS, o && typeof o === "object" ? o : {})
    r.channels = (Array.isArray(r.channels) ? r.channels : r.channels ? [r.channels] : []).filter(function (c) { return c && typeof c === "object" }).map(function (c) { return Object.assign({}, c) })
    r.agents = Array.isArray(r.agents) ? r.agents.map(String) : typeof r.agents === "string" && r.agents ? r.agents.split(",").map(function (s) { return s.trim() }).filter(Boolean) : []
    r.screen = Object.assign({}, SCREEN, r.screen && typeof r.screen === "object" ? r.screen : {})
    r.screen.heartbeatSeconds = Number(r.screen.heartbeatSeconds) || 0
    r.screen.contextWindow = Number(r.screen.contextWindow) || 0
    r.screen.format = r.screen.format === "text" ? "text" : "json"
    return r
  }
  function change() { note = ["", false]; renderBar() }

  function toggle(on, label, fn) {
    var b = el("button", "switch")
    b.type = "button"
    b.setAttribute("role", "switch")
    b.setAttribute("aria-checked", on ? "true" : "false")
    b.setAttribute("aria-label", label)
    b.addEventListener("click", function () {
      var next = b.getAttribute("aria-checked") !== "true"
      b.setAttribute("aria-checked", next ? "true" : "false")
      fn(next)
    })
    return b
  }

  // the app's own menu, not a native select
  function menu(label, items, current, pick) {
    var wrap = el("div", "menu")
    var btn = el("button", "", label)
    btn.type = "button"
    btn.setAttribute("aria-haspopup", "listbox")
    var pop = el("div", "pop")
    pop.hidden = true
    pop.setAttribute("role", "listbox")
    items.forEach(function (it) {
      var o = el("button", "", it[1])
      o.type = "button"
      o.setAttribute("role", "option")
      o.setAttribute("aria-selected", it[0] === current ? "true" : "false")
      o.addEventListener("click", function () { close(); pick(it[0]) })
      pop.appendChild(o)
    })
    function close() { pop.hidden = true; btn.setAttribute("aria-expanded", "false"); if (openMenu === close) openMenu = null }
    btn.addEventListener("click", function (e) {
      e.stopPropagation()
      var was = pop.hidden
      if (openMenu) openMenu()
      if (was) { pop.hidden = false; btn.setAttribute("aria-expanded", "true"); openMenu = close }
    })
    wrap.append(btn, pop)
    return wrap
  }
  document.addEventListener("click", function () { if (openMenu) openMenu() })
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && openMenu) openMenu() })

  function numberRow(label, key, obj) {
    var o = obj || draft
    var row = el("div", "row")
    var l = el("label", "", t(label))
    var i = el("input")
    i.type = "number"; i.min = "0"; i.value = String(o[key])
    i.addEventListener("input", function () { o[key] = Math.max(0, Number(i.value) || 0); change() })
    row.append(l, i)
    return row
  }
  function switchRow(label, key, obj) {
    var o = obj || draft
    var row = el("div", "row")
    row.append(el("span", "name", t(label)), toggle(o[key] !== false && !!o[key], t(label), function (v) { o[key] = v; change() }))
    return row
  }
  function textRow(label, key, obj, placeholder, secret) {
    var row = el("div", "row")
    var l = el("label", "", t(label))
    var i = el("input")
    i.type = secret ? "password" : "text"
    i.autocomplete = "off"
    i.spellcheck = false
    if (placeholder) i.placeholder = placeholder
    i.value = obj[key] == null ? "" : String(obj[key])
    i.addEventListener("input", function () { obj[key] = i.value.trim(); change() })
    row.append(l, i)
    return row
  }

  function missing(c) {
    var k = KINDS[c.type]
    return !k || k.fields.some(function (f) { return f[3] && (c[f[0]] == null || String(c[f[0]]).trim() === "") })
  }

  function channel(c, i) {
    var k = KINDS[c.type]
    var box = el("div", "box chan" + (c.off ? " paused" : ""))
    var head = el("div", "chan-head")
    head.appendChild(el("span", "title", k ? t(k.name) : String(c.type || "?")))
    if (!c.off && missing(c)) head.appendChild(el("span", "warn", t("Incomplete, skipped")))
    var rm = el("button", "quiet", t("Remove"))
    rm.type = "button"
    rm.addEventListener("click", function () { draft.channels.splice(i, 1); change(); render() })
    head.append(toggle(!c.off, t("Sending"), function (v) { if (v) delete c.off; else c.off = true; box.classList.toggle("paused", !v); change() }), rm)
    box.appendChild(head)
    if (k) {
      var fields = el("div", "fields")
      k.fields.forEach(function (f) {
        var id = "c" + i + f[0]
        var lab = el("label", "", t(f[1]))
        lab.htmlFor = id
        var inp = el("input")
        inp.id = id
        inp.type = f[2] === "secret" ? "password" : f[2] === "number" ? "number" : "text"
        inp.autocomplete = "off"
        inp.spellcheck = false
        inp.value = c[f[0]] == null ? "" : String(c[f[0]])
        inp.addEventListener("input", function () {
          var v = inp.value.trim()
          if (v === "") delete c[f[0]]
          else if (f[2] === "number" || (f[0] === "chatId" && /^-?\d+$/.test(v))) c[f[0]] = Number(v)
          else c[f[0]] = v
          change()
        })
        fields.append(lab, inp)
      })
      box.appendChild(fields)
    }
    return box
  }

  var bar = el("div", "bar")
  function renderBar() {
    bar.textContent = ""
    var d = dirty()
    var s = el("span", "status" + (note[1] ? " error" : ""), note[0] || (d ? t("Unsaved changes") : ""))
    var b = el("button", "primary", t("Save"))
    b.type = "button"
    b.disabled = !d || busy
    b.addEventListener("click", function () { save(draft, true) })
    bar.append(s, b)
  }

  function save(next, full) {
    busy = true; renderBar()
    return window.magpie.options.set(next).then(function (got) {
      saved = fill(got)
      if (full) draft = fill(got)
      note = [t("Saved"), false]
    }).catch(function () {
      note = [t("Could not save"), true]
    }).then(function () { busy = false; if (full) render(); else renderBar() })
  }

  // ---- troubleshooting log, served by main.mjs on the plugin's page service
  var logState = { entries: [], seq: 0, stats: null, level: "all", error: false, timer: null, refs: null, note: ["", false] }
  var LEVELS = [["all", "All levels"], ["info", "Info"], ["warn", "Warn"], ["error", "Error"]]

  function logApi(path, opts) {
    return fetch(new URL(path, window.location.href), Object.assign({ cache: "no-store" }, opts || {})).then(function (r) {
      if (!r.ok) throw new Error(String(r.status))
      return r.json()
    })
  }
  function visibleLogs() {
    return logState.entries.filter(function (e) { return logState.level === "all" || e.level === logState.level })
  }
  function loadLogs() {
    return logApi("api/logs?since=" + logState.seq).then(function (d) {
      if (!d || !d.ok) throw new Error("bad response")
      logState.error = false
      logState.stats = d.stats || null
      if (Array.isArray(d.entries) && d.entries.length) {
        d.entries.forEach(function (e) {
          if (e && typeof e.n === "number" && e.n > logState.seq) { logState.entries.push(e); logState.seq = e.n }
        })
        if (logState.entries.length > 500) logState.entries = logState.entries.slice(-500)
      }
      if (typeof d.seq === "number" && d.seq > logState.seq) logState.seq = d.seq
      renderLogList()
    }).catch(function () {
      logState.error = true
      renderLogList()
    })
  }
  function renderLogList() {
    var refs = logState.refs
    if (!refs) return
    var list = refs.list
    var stick = list.scrollHeight - list.scrollTop - list.clientHeight < 24
    list.textContent = ""
    var rows = visibleLogs()
    if (logState.error) {
      list.appendChild(el("div", "log-empty error", t("Log service unavailable")))
    } else if (!rows.length) {
      list.appendChild(el("div", "log-empty", t("No log entries yet")))
    } else {
      rows.forEach(function (e) {
        var row = el("div", "log-line " + (e.level === "warn" || e.level === "error" ? e.level : "info"))
        var extra = e.data && typeof e.data === "object" && Object.keys(e.data).length ? " " + JSON.stringify(e.data) : ""
        row.append(
          el("span", "log-time", new Date(e.t || 0).toLocaleTimeString()),
          el("span", "log-level", e.level || "info"),
          el("span", "log-area", e.area || "plugin"),
          el("span", "log-msg", (e.message || "") + extra)
        )
        list.appendChild(row)
      })
    }
    if (stick) list.scrollTop = list.scrollHeight
    var st = logState.stats
    var parts = []
    if (st) {
      parts.push(t("Entries") + " " + st.count + "/" + st.limit)
      if (st.lastAt) parts.push(t("Last activity") + " " + new Date(st.lastAt).toLocaleTimeString())
      if (st.sending) parts.push(t("Sending in flight") + " " + st.sending)
      parts.push(t("Sent") + " " + st.sent + " · " + t("Failed") + " " + st.failed)
    }
    if (logState.note[0]) parts.push(logState.note[0])
    refs.status.textContent = parts.join(" · ")
    refs.status.className = "status log-status" + (logState.error || logState.note[1] ? " error" : "")
  }
  function copyLogs() {
    var text = visibleLogs().map(function (e) {
      var extra = e.data && typeof e.data === "object" && Object.keys(e.data).length ? " " + JSON.stringify(e.data) : ""
      return new Date(e.t || 0).toISOString() + " [" + (e.level || "info") + "] " + (e.area || "plugin") + ": " + (e.message || "") + extra
    }).join("\n")
    var p
    try { p = window.magpie.copy ? window.magpie.copy(text) : navigator.clipboard.writeText(text) } catch (e) { p = Promise.reject(e) }
    Promise.resolve(p).then(function () {
      logState.note = [t("Copied"), false]; renderLogList()
    }).catch(function () {
      logState.note = [t("Could not copy"), true]; renderLogList()
    })
  }
  function clearLogs() {
    logApi("api/clear", { method: "POST" }).then(function (d) {
      logState.entries = []
      if (d && typeof d.seq === "number") logState.seq = d.seq
      if (d && d.stats) logState.stats = d.stats
      logState.note = [t("Cleared"), false]
      renderLogList()
    }).catch(function () {
      logState.error = true; renderLogList()
    })
  }
  function startLogs() {
    if (logState.timer) return
    loadLogs()
    logState.timer = setInterval(function () { if (!document.hidden) loadLogs() }, 2000)
  }

  function render() {
    root.textContent = ""
    var head = el("header")
    head.appendChild(el("h1", "", t("Notify")))
    head.appendChild(toggle(draft.enabled !== false, t("Notifications on"), function (v) {
      // the switch saves at once, and only itself
      draft.enabled = v
      save(Object.assign({}, saved, { enabled: v }), false)
    }))
    root.appendChild(head)

    var ch = el("section")
    var h = el("div", "head")
    h.appendChild(el("h2", "", t("Channels")))
    h.appendChild(menu(t("Add channel"), Object.keys(KINDS).map(function (k) { return [k, t(KINDS[k].name)] }), "", function (kind) {
      draft.channels.push({ type: kind }); change(); render()
    }))
    ch.appendChild(h)
    if (!draft.channels.length) ch.appendChild(el("div", "box empty", t("No channel yet. Nothing is sent.")))
    draft.channels.forEach(function (c, i) { ch.appendChild(channel(c, i)) })
    root.appendChild(ch)

    var w = el("section")
    w.appendChild(el("div", "head")).appendChild(el("h2", "", t("When to send")))
    var box = el("div", "box")
    box.appendChild(numberRow("Only turns longer than (minutes)", "minMinutes"))
    box.appendChild(numberRow("One push per conversation every (seconds)", "cooldownSeconds"))
    box.appendChild(switchRow("Turns that end in an error", "errors"))
    box.appendChild(switchRow("Turns stopped by the user (Esc in Claude Code)", "interrupts"))
    box.appendChild(switchRow("Account needs signing in again", "accounts"))
    box.appendChild(switchRow("Include the start of the reply", "includeText"))
    box.appendChild(switchRow("Also gateway-key and remote requests", "allOrigins"))
    var ag = el("div", "row")
    var al = el("label", "", t("Only these agents (ids, comma separated)"))
    var ai = el("input"); ai.type = "text"; ai.placeholder = "claude, codex"; ai.style.maxWidth = "200px"; ai.spellcheck = false
    ai.value = draft.agents.join(", ")
    ai.addEventListener("input", function () { draft.agents = ai.value.split(",").map(function (s) { return s.trim() }).filter(Boolean); change() })
    ag.append(al, ai)
    box.appendChild(ag)
    var lr = el("div", "row")
    lr.appendChild(el("span", "name", t("Language of the push")))
    lr.appendChild(menu(LANGS.filter(function (l) { return l[0] === draft.lang })[0] ? LANGS.filter(function (l) { return l[0] === draft.lang })[0][1] : draft.lang, LANGS, draft.lang, function (v) { draft.lang = v; change(); render() }))
    box.appendChild(lr)
    w.appendChild(box)
    root.appendChild(w)

    var sc = el("section")
    sc.appendChild(el("div", "head")).appendChild(el("h2", "", t("Status screen (ntfy)")))
    var sb = el("div", "box")
    sb.appendChild(switchRow("Status screen on", "enabled", draft.screen))
    sb.appendChild(textRow("Server", "server", draft.screen, "https://ntfy.sh"))
    sb.appendChild(textRow("Topic", "topic", draft.screen))
    sb.appendChild(textRow("Token", "token", draft.screen, "", true))
    sb.appendChild(numberRow("Heartbeat every (seconds, 0 off)", "heartbeatSeconds", draft.screen))
    sb.appendChild(numberRow("Context window (tokens, 0 off)", "contextWindow", draft.screen))
    sb.appendChild(switchRow("Show what was asked", "showQuery", draft.screen))
    sb.appendChild(switchRow("Show tool inputs", "showInputs", draft.screen))
    var fr = el("div", "row")
    fr.appendChild(el("span", "name", t("Payload format")))
    var cur = FORMATS.filter(function (f) { return f[0] === draft.screen.format })[0] || FORMATS[0]
    fr.appendChild(menu(t(cur[1]), FORMATS.map(function (f) { return [f[0], t(f[1])] }), draft.screen.format, function (v) { draft.screen.format = v; change(); render() }))
    sb.appendChild(fr)
    sc.appendChild(sb)
    root.appendChild(sc)

    var lg = el("section")
    var lh = el("div", "head")
    lh.appendChild(el("h2", "", t("Logs (troubleshooting)")))
    var actions = el("div", "log-actions")
    var curLevel = LEVELS.filter(function (l) { return l[0] === logState.level })[0] || LEVELS[0]
    actions.appendChild(menu(t(curLevel[1]), LEVELS.map(function (l) { return [l[0], t(l[1])] }), logState.level, function (v) {
      logState.level = v; render()
    }))
    var copyBtn = el("button", "quiet", t("Copy logs"))
    copyBtn.type = "button"
    copyBtn.addEventListener("click", copyLogs)
    var clearBtn = el("button", "quiet", t("Clear logs"))
    clearBtn.type = "button"
    clearBtn.addEventListener("click", clearLogs)
    actions.append(copyBtn, clearBtn)
    lh.appendChild(actions)
    lg.appendChild(lh)
    lg.appendChild(el("p", "log-hint", t("The latest 500 log entries are kept in memory for troubleshooting and cleared when the plugin restarts.")))
    var lb = el("div", "box")
    var logStatus = el("div", "status log-status")
    var logList = el("div", "log-list")
    lb.append(logStatus, logList)
    lg.appendChild(lb)
    root.appendChild(lg)
    logState.refs = { list: logList, status: logStatus }
    renderLogList()

    root.appendChild(bar)
    renderBar()
  }

  window.NotifyI18n.onChange(function () { if (draft) render() })
  window.magpie.ready.then(function () { return window.magpie.options.get() }).then(function (o) {
    // The static page cannot fetch anything (magpie's frame has
    // connect-src 'none'). Move it to the plugin's own page service, which
    // serves the same page and the log API; the service's bridge marks
    // __notifyService so this runs once.
    if (!SERVICE) {
      var base = window.magpie.service || ("http://127.0.0.1:" + (Number(o && o.port) || 3499) + "/")
      if (base) { if (!/\/$/.test(base)) base += "/"; window.location.replace(base); return }
    }
    saved = fill(o); draft = fill(o); render(); startLogs()
  }).catch(function () {
    root.textContent = t("Could not read the settings")
  })
})()
