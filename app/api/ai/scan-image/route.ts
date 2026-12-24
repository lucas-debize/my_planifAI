import { NextResponse } from "next/server"
import { transcribeImageBuffer } from "@/lib/actions/ai"
import {
  extractMealsFromText,
  extractRecipesFromTextLocal,
  type ExtractedMealBatch,
  type ExtractedRecipe,
} from "@/lib/ai/recipe-extractor"
import {
  PLANNING_OR_LIST_VISION_PROMPT,
  isAiErrorOrRefusalText,
  parsePlanningOrListVisionResponse,
} from "@/lib/ai/error-guard"
import {
  RECIPE_VISION_PROMPT,
  formatExtractedRecipesAsText,
  readRecipeJsonPayload,
} from "@/lib/ai/recipe-ai-extractor"
import { createClient } from "@/lib/supabase/server"

export const dynamic = "force-dynamic"
export const maxDuration = 60

const UNREADABLE_RECIPE_ERROR =
  "Aucune recette ni aucun plat n'a pu être identifié sur cette photo. Vérifiez la netteté de l'image ou utilisez l'onglet Texte."

const UNREADABLE_PLANNING_ERROR =
  "Aucun plat n'a pu être identifié sur cette photo. Vérifiez la netteté de l'image ou utilisez l'onglet Texte."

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

    if (importMode === "recipe") {
      const rawResponse = await transcribeImageBuffer(buffer, mimeType, customApiKey, {
        prompt: RECIPE_VISION_PROMPT,
        jsonMode: true,
        maxTokens: 3500,
      })

      const payload = readRecipeJsonPayload(rawResponse, "image")
      let meals: ExtractedRecipe[]

      if (payload.isJson) {
        if (payload.recipes.length === 0) {
          return NextResponse.json(
            { error: payload.error || UNREADABLE_RECIPE_ERROR },
            { status: 422 }
          )
        }
        meals = payload.recipes
      } else {
        if (isAiErrorOrRefusalText(rawResponse)) {
          return NextResponse.json({ error: UNREADABLE_RECIPE_ERROR }, { status: 422 })
        }
        meals = extractRecipesFromTextLocal(rawResponse, "image").meals
        if (meals.length === 0) {
          return NextResponse.json({ error: UNREADABLE_RECIPE_ERROR }, { status: 422 })
        }
      }

      const transcribedText = formatExtractedRecipesAsText(meals)
      const result: ExtractedMealBatch = {
        kind: meals.length > 1 ? "list" : "single",
        meals,
        source: "image",
      }

      return NextResponse.json({
        transcribedText,
        result,
        recipe: meals[0],
      })
    }

    const rawResponse = await transcribeImageBuffer(buffer, mimeType, customApiKey, {
      prompt: PLANNING_OR_LIST_VISION_PROMPT,
      jsonMode: true,
      maxTokens: 3500,
    })

    const parsed = parsePlanningOrListVisionResponse(rawResponse)
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 422 })
    }

    let transcribedText: string
    switch (parsed.kind) {
      case "planning":
        transcribedText = parsed.lines.join("\n")
        break
      case "list":
        transcribedText = parsed.dishes.join("\n")
        break
      case "raw":
        transcribedText = parsed.text
        break
      default: {
        const _exhaustive: never = parsed
        return _exhaustive
      }
    }

    if (!transcribedText.trim()) {
      return NextResponse.json({ error: UNREADABLE_PLANNING_ERROR }, { status: 422 })
    }

    let result: ExtractedMealBatch
    try {
      result = extractMealsFromText(transcribedText, "image", "list", {
        splitCompoundDishes: true,
        skipOcrGibberishCheck: parsed.kind !== "raw",
      })
    } catch (extractErr) {
      const message =
        extractErr instanceof Error ? extractErr.message : UNREADABLE_PLANNING_ERROR
      return NextResponse.json({ error: message }, { status: 422 })
    }

    if (result.meals.length === 0) {
      return NextResponse.json({ error: UNREADABLE_PLANNING_ERROR }, { status: 422 })
    }

    return NextResponse.json({
      transcribedText,
      result,
      recipe: result.meals[0],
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
