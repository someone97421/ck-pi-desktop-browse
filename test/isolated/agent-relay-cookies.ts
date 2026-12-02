import { expect, test } from "bun:test"
import { parseExtensionCommand } from "../../src/agent-relay/protocol"
import { installChrome } from "../chrome-stub"
import { installFakeRelaySocket } from "../relay-stub"

const stub = installChrome()
Object.assign(globalThis, { __OPENCODE_BROWSER_BUILD__: "test" })
const TOKEN = "test-token-0123456789abcdefghijklmnopqrstuv"
const PORT = 19909
const socket = installFakeRelaySocket({ port: PORT, token: TOKEN })
await stub.chrome.storage.local.set({ agentRelayPort: PORT, agentRelayTokens: { [`127.0.0.1:${PORT}`]: TOKEN } })
const { createAgentRelay } = await import("../../src/background/agent-relay")
const relay = createAgentRelay({ changed: () => {}, badgesChanged: () => {} })

async function until(check: () => boolean) {
  for (let i = 0; i < 1_500 && !check(); i++) await Bun.sleep(10)
  expect(check()).toBe(true)
}
await until(() => relay.state().status === "connected")

let nextId = 1
async function callCookies(params?: Record<string, string>) {
  const id = nextId++
  socket().deliver(params ? { id, method: "cookies.getAll", params } : { id, method: "cookies.getAll" })
  await until(() => socket().received.some((message) => message.id === id))
  return socket().received.find((message) => message.id === id)!
}

test("协议接受 cookies.getAll 命令", () => {
  expect(parseExtensionCommand(JSON.stringify({ id: 9, method: "cookies.getAll", params: { url: "https://example.test/" } }))).toEqual({
    id: 9,
    method: "cookies.getAll",
    params: { url: "https://example.test/" },
  })
})

test("cookies.getAll 合并去重 url 与 domain 查询结果并过滤第三方分区 Cookie", async () => {
  const queries: chrome.cookies.GetAllDetails[] = []
  const sample = [
    { name: "sid", value: "v1", domain: ".example.test", path: "/", secure: true, httpOnly: true, hostOnly: false, session: false, sameSite: "lax", expirationDate: 1900000000, storeId: "0" },
    { name: "chip", value: "v2", domain: ".example.test", path: "/", secure: true, httpOnly: false, hostOnly: false, session: true, sameSite: "no_restriction", storeId: "0", partitionKey: { topLevelSite: "https://other.test" } },
  ]
  const extra = [
    { name: "sid", value: "v1", domain: ".example.test", path: "/", secure: true, httpOnly: true, hostOnly: false, session: false, sameSite: "lax", expirationDate: 1900000000, storeId: "0" },
    { name: "sso", value: "v3", domain: "auth.example.test", path: "/", secure: true, httpOnly: true, hostOnly: true, session: true, sameSite: "strict", storeId: "0" },
  ]
  ;(chrome as unknown as { cookies?: unknown }).cookies = {
    getAll: async (details: chrome.cookies.GetAllDetails) => {
      queries.push(details)
      return details.url ? sample : extra
    },
  }
  const reply = await callCookies({ url: "https://www.example.test/", domain: "example.test" })
  expect(reply.error).toBeUndefined()
  expect(queries).toEqual([{ url: "https://www.example.test/" }, { domain: "example.test" }])
  expect(reply.result).toEqual({
    cookies: [
      { name: "sid", value: "v1", domain: ".example.test", path: "/", secure: true, httpOnly: true, hostOnly: false, session: false, sameSite: "lax", expirationDate: 1900000000 },
      { name: "sso", value: "v3", domain: "auth.example.test", path: "/", secure: true, httpOnly: true, hostOnly: true, session: true, sameSite: "strict" },
    ],
  })
})
