// The bridge for the page when it is served by the plugin's own log service.
// It speaks the same postMessage protocol as magpie's _magpie/bridge.js
// (the page still runs in magpie's frame, so options.get/set and copy go to
// the window), and marks this page so app.js does not redirect again.
(function () {
  "use strict"
  var waiting = new Map()
  var next = 0
  var themed = []
  var vis = []

  function call(method, params) {
    return new Promise(function (resolve, reject) {
      var id = ++next
      waiting.set(id, { resolve: resolve, reject: reject })
      parent.postMessage({ magpie: 1, id: id, method: method, params: params || {} }, "*")
    })
  }
  function paint(theme) {
    var s = document.documentElement.style
    if (!theme) return
    var vars = { bg: "--magpie-bg", card: "--magpie-card", fg: "--magpie-fg", muted: "--magpie-muted", line: "--magpie-line", accent: "--magpie-accent", accentSoft: "--magpie-accent-soft", red: "--magpie-red", font: "--magpie-font" }
    Object.keys(vars).forEach(function (k) { if (theme[k]) s.setProperty(vars[k], theme[k]) })
  }
  window.addEventListener("message", function (e) {
    if (e.source !== parent) return
    var m = e.data
    if (!m || m.magpie !== 1) return
    if (m.event === "theme") {
      api.theme = m.data || {}
      paint(api.theme)
      themed.forEach(function (f) { try { f(api.theme) } catch (err) {} })
      return
    }
    if (m.event === "visibility") {
      api.visible = !!(m.data && m.data.visible)
      vis.forEach(function (f) { try { f(api.visible) } catch (err) {} })
      return
    }
    var w = waiting.get(m.id)
    if (!w) return
    waiting.delete(m.id)
    if (m.error) w.reject(new Error(m.error))
    else w.resolve(m.result)
  })
  function report(err) {
    try { parent.postMessage({ magpie: 1, method: "error", params: { message: String((err && err.message) || err) } }, "*") } catch (e) {}
  }
  window.addEventListener("error", function (e) { if (e && e.error) report(e.error) })
  window.addEventListener("unhandledrejection", function (e) { report(e.reason) })

  var api = {
    __notifyService: true,
    theme: null,
    context: {},
    service: "",
    visible: true,
    onTheme: function (fn) { themed.push(fn); if (api.theme) { try { fn(api.theme) } catch (e) {} } },
    onVisibility: function (fn) { vis.push(fn) },
    onAction: function () {},
    options: {
      get: function () { return call("options.get") },
      set: function (options) { return call("options.set", { options: options }) },
    },
    read: function (name, params) { return call("read", { name: name, params: params }) },
    openPlugin: function (name) { return call("plugin.open", { name: name }) },
    open: function (url) { return call("url.open", { url: url }) },
    copy: function (text) { return call("text.copy", { text: text }) },
    busy: function (on) {
      try { parent.postMessage({ magpie: 1, method: "busy", params: { busy: !!on } }, "*") } catch (e) {}
    },
    image: {
      copy: function (png) { return call("image.copy", { png: png }) },
      save: function (png, name) { return call("image.save", { png: png, name: name }) },
    },
  }
  api.ready = call("hello").then(function (res) {
    res = res || {}
    var context = res.context
    var service = res.service
    api.context = context && typeof context === "object" ? context : {}
    api.service = typeof service === "string" ? service : ""
    delete res.context
    delete res.service
    var visible = res.visible
    delete res.visible
    delete res.panel
    api.theme = res
    if (visible === false) api.visible = false
    paint(res)
    return res
  }).catch(function (e) { report(e); return {} })
  window.magpie = api
})()
