import { NextResponse } from "next/server"
import { CLOUDFLARE_VISION_MODEL } from "@/lib/ai/cloudflare-vision"
import { getSupabasePublicConfig } from "@/lib/supabase/env"

export const dynamic = "force-dynamic"

export async function GET() {
  return NextResponse.json({
    status: "ok",
    timestamp: new Date().toISOString(),
    database: getSupabasePublicConfig() ? "not_checked" : "not_configured",
    aiVision: {
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      glmConfigured: Boolean(process.env.GLM_API_KEY || process.env.ZHIPU_API_KEY),
      openaiConfigured: Boolean(process.env.OPENAI_API_KEY),
      cloudflareConfigured: Boolean(
        process.env.CLOUDFLARE_ACCOUNT_ID?.trim() && process.env.CLOUDFLARE_API_TOKEN?.trim()
      ),
      cloudflareModel: CLOUDFLARE_VISION_MODEL,
    },
  })
}
