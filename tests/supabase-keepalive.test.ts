import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { GET as health } from "../app/api/health/route"
import { GET as keepalive } from "../app/api/cron/supabase/route"

const secret = "test-cron-secret"
const key = "test-publishable-key"
const envKeys = ["CRON_SECRET", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "GEMINI_API_KEY"]
const originalEnv = envKeys.map((name) => [name, process.env[name]] as const)
const originalFetch = globalThis.fetch
let calls: Array<{ url: string; init?: RequestInit }> = []
let responseFor: (init?: RequestInit) => Response = () => Response.json(null)

beforeEach(() => {
  process.env.CRON_SECRET = secret
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co/"
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = key
  process.env.GEMINI_API_KEY = "test-gemini-secret"
  calls = []
  responseFor = (init) => {
    const body = JSON.parse(String(init?.body))
    return Response.json(body.name.trim().replace(/\s+/g, " ").toLowerCase())
  }
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: async (url: string, init?: RequestInit) => {
      calls.push({ url, init })
      return responseFor(init)
    },
  })
})

afterEach(() => {
  globalThis.fetch = originalFetch
  for (const [name, value] of originalEnv) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

function request(authorization?: string) {
  return new Request("https://example.vercel.app/api/cron/supabase", {
    headers: authorization ? { authorization } : {},
  })
}

describe("Supabase keepalive", () => {
  it("rejects unauthorized requests before any network call", async () => {
    expect((await keepalive(request())).status).toBe(401)
    expect((await keepalive(request("Bearer wrong"))).status).toBe(401)
    delete process.env.CRON_SECRET
    expect((await keepalive(request("Bearer undefined"))).status).toBe(401)
    process.env.CRON_SECRET = "   "
    expect((await keepalive(request("Bearer"))).status).toBe(401)
    expect(calls.length).toBe(0)
  })

  it("requires Supabase configuration", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    expect((await keepalive(request(`Bearer ${secret}`))).status).toBe(503)
    expect(calls.length).toBe(0)
  })

  it("runs three uncached database RPCs using only the public key", async () => {
    const response = await keepalive(request(`Bearer ${secret}`))
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(calls.length).toBe(3)
    expect(new Set(calls.map(({ init }) => init?.body)).size).toBe(3)
    for (const { url, init } of calls) {
      expect(url).toBe("https://example.supabase.co/rest/v1/rpc/normalize_ingredient_name")
      expect(init?.method).toBe("POST")
      expect(init?.cache).toBe("no-store")
      expect(init?.redirect).toBe("error")
      expect(new Headers(init?.headers).get("apikey")).toBe(key)
      expect(new Headers(init?.headers).get("authorization")).toBeNull()
    }
  })

  it("rejects a successful HTTP status with an unexpected RPC result", async () => {
    responseFor = () => Response.json("unexpected")
    expect((await keepalive(request(`Bearer ${secret}`))).status).toBe(502)
  })

  it("rejects provider errors and does not expose their details", async () => {
    responseFor = () => new Response(secret, { status: 503 })
    const response = await keepalive(request(`Bearer ${secret}`))
    expect(response.status).toBe(502)
    expect(await response.text()).not.toContain(secret)
  })

  it("rejects network failures without exposing their details", async () => {
    responseFor = () => { throw new Error(secret) }
    const response = await keepalive(request(`Bearer ${secret}`))
    expect(response.status).toBe(502)
    expect(await response.text()).not.toContain(secret)
  })

  it("serves public health checks without contacting external services", async () => {
    const response = await health()
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.status).toBe("ok")
    expect(body.aiVision.cloudflareConfigured).toBeDefined()
    expect(body.aiVision.cloudflareModel).toBeDefined()
    expect(calls.length).toBe(0)
  })
})
