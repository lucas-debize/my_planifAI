import { NextResponse } from "next/server"
import { transcribeImageBuffer } from "@/lib/actions/ai"
import { extractMealsFromText } from "@/lib/ai/recipe-extractor"
import { createClient } from "@/lib/supabase/server"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function POST(req: Request) {
  try {
    const supabase = await createClient()
    const { data: claimsData } = await supabase.auth.getClaims()
    const authUid = claimsData?.claims?.sub
    if (!authUid || typeof authUid !== "string") {
      return NextResponse.json(
        { error: "Connexion requise pour analyser une photo.", code: "UNAUTHENTICATED" },
        { status: 401 }
      )
    }

    const formData = await req.formData()
    const file = formData.get("image")
    if (!file || !(file instanceof File)) {
      return NextResponse.json(
        { error: "Veuillez sélectionner ou prendre une photo de recette." },
        { status: 400 }
      )
    }

    if (file.size > 12 * 1024 * 1024) {
      return NextResponse.json(
        { error: "L'image est trop volumineuse (maximum 12 Mo)." },
        { status: 400 }
      )
    }

    const customApiKey = formData.get("customApiKey")?.toString()?.trim() || undefined
    const importMode = formData.get("importMode")?.toString()?.trim()
    const arrayBuffer = await file.arrayBuffer()
    const buffer = Buffer.from(arrayBuffer)
    let mimeType = file.type
    if (!mimeType || mimeType === "application/octet-stream") {
      const ext = file.name?.toLowerCase().split(".").pop()
      if (ext === "png") mimeType = "image/png"
      else if (ext === "webp") mimeType = "image/webp"
      else mimeType = "image/jpeg"
    }

    const transcribedText = await transcribeImageBuffer(buffer, mimeType, customApiKey)

    if (!transcribedText || transcribedText.length < 5) {
      return NextResponse.json(
        {
          error:
            "Aucun texte n'a pu être déchiffré sur cette image. Vérifiez la netteté et l'éclairage de la photo, ou configurez une clé d'API Vision (GEMINI_API_KEY, OPENAI_API_KEY ou GLM_API_KEY).",
        },
        { status: 422 }
      )
    }
    const result = extractMealsFromText(transcribedText, "image", "list", {
      splitCompoundDishes: importMode !== "recipe",
    })
    const recipe = result.meals[0] || {
      title: "Nouvelle recette",
      ingredients: [],
      detailedIngredients: [],
      source: "image" as const,
    }

    return NextResponse.json({
      transcribedText,
      result,
      recipe,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erreur lors de l'analyse de l'image."
    const isNoKey = message.includes("Aucune clé Vision IA") || message.includes("NO_VISION_KEY")
    return NextResponse.json(
      { error: message, code: isNoKey ? "NO_VISION_KEY" : "SCAN_ERROR" },
      { status: isNoKey ? 400 : 500 }
    )
  }
}
