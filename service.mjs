// The loopback HTTP service behind the plugin's troubleshooting log page.
// Kept out of main.mjs on purpose: magpie's plugin host calls every function
// a plugin's entry file exports as a plugin function, so main.mjs must only
// export the default plugin function.
import { createServer } from "node:http"
import { readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { log, errorText, entriesSince, clearLogs, stats } from "./logs.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const page = join(here, "page")
const DEFAULT_PORT = 3499
const FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/index.html": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/i18n.js": ["i18n.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/_magpie/bridge.js": ["bridge.js", "text/javascript; charset=utf-8"],
}

let running = null

function send(res, code, body) {
  if (res.headersSent) { try { res.end() } catch {} ; return }
  const text = JSON.stringify(body)
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    // The page is served through magpie in a sandboxed frame, so its origin
    // is opaque and every fetch (even a relative one) is a CORS request.
    "access-control-allow-origin": "*",
  })
  res.end(text)
}

function policy(req) {
  const port = req.socket.localPort || DEFAULT_PORT
  const local = `http://127.0.0.1:${port} http://localhost:${port}`
  return [
    `default-src 'self' ${local}`,
    `script-src 'self' ${local}`,
    `style-src 'self' 'unsafe-inline' ${local}`,
    "connect-src 'self' http: https:",
    "img-src 'self' data:",
    "frame-ancestors * wails:",
  ].join("; ")
}

export function createLogServer() {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1")
      const path = url.pathname
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "content-type",
          "access-control-max-age": "600",
        })
        res.end()
        return
      }
      if (path === "/api/logs" && req.method === "GET") {
        const s = stats()
        return send(res, 200, { ok: true, seq: s.seq, stats: s, entries: entriesSince(url.searchParams.get("since") || 0) })
      }
      if (path === "/api/clear" && req.method === "POST") {
        const seq = clearLogs()
        return send(res, 200, { ok: true, seq, stats: stats() })
      }
      const file = FILES[path]
      if (file && (req.method === "GET" || req.method === "HEAD")) {
        const body = await readFile(join(page, file[0]))
        res.writeHead(200, {
          "content-type": file[1],
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "access-control-allow-origin": "*",
          "content-security-policy": policy(req),
        })
        res.end(req.method === "HEAD" ? undefined : body)
        return
      }
      return send(res, 404, { ok: false, error: "not found" })
    } catch (e) {
      log("error", "page", `页面服务请求失败: ${errorText(e)}`)
      try { send(res, 500, { ok: false, error: "internal error" }) } catch {}
    }
  })
}

export function startLogServer(options = {}) {
  if (running) return running
  const wanted = Number(options.port)
  const port = Number.isInteger(wanted) && wanted > 0 && wanted < 65536 ? wanted : DEFAULT_PORT
  const server = createLogServer()
  running = server
  server.on("error", (e) => {
    running = null
    const message = `日志页面服务启动失败 (127.0.0.1:${port}): ${errorText(e)}`
    log("error", "page", message)
    try { console.error(`[gateway-notify] ${message}`) } catch {}
  })
  server.listen(port, "127.0.0.1", () => {
    log("info", "plugin", `插件已启动，日志页面服务 127.0.0.1:${port}`)
  })
  return server
}

export function stopLogServer() {
  return new Promise((resolve) => {
    if (!running) { resolve(); return }
    const server = running
    running = null
    server.close(() => resolve())
  })
}
