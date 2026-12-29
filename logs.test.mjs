// The in-memory troubleshooting log and the loopback page service that
// serves it: bounded entries, secrets stripped, API and CSP behavior.
import { afterEach, beforeEach, expect, test } from "bun:test"
import { log, errorText, redact, entriesSince, clearLogs, stats } from "./logs.mjs"
import { createLogServer } from "./service.mjs"

beforeEach(() => { clearLogs() })

test("log keeps a bounded ring, redacts secrets and filters by seq", () => {
  log("info", "send", "ok https://open.feishu.cn/open-apis/bot/v2/hook/secret-uuid?token=abc", { webhook: "https://secret", title: "t" })
  log("warn", "turn", "failed https://sctapi.ftqq.com/SCT123.send Bearer abc.def", { token: "x", ms: 12 })
  const rows = entriesSince(0)
  expect(rows).toHaveLength(2)
  expect(rows[0].message).not.toContain("secret-uuid")
  expect(rows[0].message).toContain("/hook/…")
  expect(rows[0].data.webhook).toBe("…")
  expect(rows[1].message).not.toContain("SCT123")
  expect(rows[1].message).toContain("Bearer …")
  expect(rows[1].data.token).toBe("…")
  expect(rows[1].data.ms).toBe(12)
  expect(entriesSince(rows[0].n)).toHaveLength(1)
  for (let i = 0; i < 520; i++) log("info", "test", `line ${i}`)
  expect(stats().count).toBe(500)
  expect(stats().limit).toBe(500)
  const seq = clearLogs()
  expect(entriesSince(0)).toEqual([])
  log("error", "test", "after clear")
  expect(entriesSince(seq)).toHaveLength(1)
  expect(entriesSince(seq)[0].n).toBe(seq + 1)
})

test("redact and errorText strip channel secrets", () => {
  expect(redact("https://api.telegram.org/bot123:ABC/sendMessage")).toBe("https://api.telegram.org/bot…/sendMessage")
  expect(redact("https://x/hook/?key=secret&sign=zzz")).toBe("https://x/hook/?…")
  expect(redact("access_token=abc123&x=1")).toContain("access_token=…")
  expect(errorText(new Error("bad https://x/hook/xyz?key=1"))).toContain("/hook/…?…")
})

test("the page service serves the page, bridge, log API and clear", async () => {
  const server = createLogServer()
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = server.address().port
  try {
    log("info", "test", "hello")
    const r = await fetch(`http://127.0.0.1:${port}/api/logs?since=0`, { headers: { Origin: "null" } })
    expect(r.status).toBe(200)
    expect(r.headers.get("access-control-allow-origin")).toBe("*")
    const data = await r.json()
    expect(data.ok).toBe(true)
    expect(data.entries.map((e) => e.message)).toContain("hello")
    expect(data.stats.seq).toBe(data.seq)

    const html = await fetch(`http://127.0.0.1:${port}/`)
    expect(html.status).toBe(200)
    expect(html.headers.get("content-security-policy")).toContain("frame-ancestors * wails:")
    expect(html.headers.get("content-security-policy")).toContain("connect-src 'self' http: https:")
    expect(html.headers.get("access-control-allow-origin")).toBe("*")
    expect(await html.text()).toContain("_magpie/bridge.js")

    const bridge = await fetch(`http://127.0.0.1:${port}/_magpie/bridge.js`)
    expect(bridge.status).toBe(200)
    expect(await bridge.text()).toContain("__notifyService")

    const cleared = await fetch(`http://127.0.0.1:${port}/api/clear`, { method: "POST" })
    const c = await cleared.json()
    expect(c.ok).toBe(true)
    expect(c.stats.count).toBe(0)
    expect((await fetch(`http://127.0.0.1:${port}/nope`)).status).toBe(404)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
})
