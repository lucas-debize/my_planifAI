import { timingSafeEqual } from "node:crypto"
import { getSupabasePublicConfig } from "@/lib/supabase/env"

export const dynamic = "force-dynamic"

const probes = [
  { name: "  keepalive  ", expected: "keepalive" },
  { name: "KEEPALIVE", expected: "keepalive" },
  { name: "keepalive   check", expected: "keepalive check" },
]

function isAuthorized(request: Request) {
  const secret = process.env.CRON_SECRET
  if (!secret?.trim()) return false

  const actual = Buffer.from(request.headers.get("authorization") ?? "")
  const expected = Buffer.from(`Bearer ${secret}`)
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

function result(status: number) {
  return Response.json({ success: status === 200 }, {
    status,
    headers: { "Cache-Control": "no-store" },
  })
}

export async function GET(request: Request) {
  if (!isAuthorized(request)) return result(401)

  const config = getSupabasePublicConfig()
  if (!config) {
    console.error("Supabase keepalive: missing database configuration")
    return result(503)
  }

  const baseUrl = config.url.replace(/\/+$/, "")
  try {
    const outcomes = await Promise.all(probes.map(async ({ name, expected }) => {
      const response = await fetch(`${baseUrl}/rest/v1/rpc/normalize_ingredient_name`, {
        method: "POST",
        headers: { apikey: config.key, "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      })
      if (!response.ok) {
        console.error("Supabase keepalive: RPC failed", { status: response.status })
        return false
      }
      const value: unknown = await response.json()
      return value === expected
    }))
    if (outcomes.every(Boolean)) return result(200)
    console.error("Supabase keepalive: unsuccessful RPC probes")
  } catch {
    console.error("Supabase keepalive: RPC request failed")
  }
  return result(502)
}
