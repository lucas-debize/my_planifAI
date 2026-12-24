import { displayName, normalizeName } from "@/lib/ingredients"
import {
  cleanIngredientName,
  getDefaultRecipeForDish,
  type ExtractedIngredient,
} from "@/lib/ai/recipe-extractor"
import { generateCloudflareText } from "@/lib/ai/cloudflare-vision"

export type GeneratedDishRecipe = {
  dish: string
  ingredients: ExtractedIngredient[]
  recipeSource: "ai" | "default" | "none"
}

export type GenerateRecipesResult = {
  recipes: Record<string, GeneratedDishRecipe>
  provider: "cloudflare" | "gemini" | "glm" | "openai" | "fallback"
  fallbackReason?: string
}

export type RecipeGeneratorEnv = {
  CLOUDFLARE_API_TOKEN?: string
  CLOUDFLARE_ACCOUNT_ID?: string
  GEMINI_API_KEY?: string
  GLM_API_KEY?: string
  ZHIPU_API_KEY?: string
  ZAI_API_KEY?: string
  OPENAI_API_KEY?: string
}

const MAX_DISHES = 40
const BATCH_SIZE = 15
const MAX_INGREDIENTS_PER_DISH = 10
const MAX_INGREDIENT_NAME_LENGTH = 80
const MAX_QUANTITY_LENGTH = 40

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function stripMarkdownFences(rawText: string): string {
  const trimmed = rawText.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n?```$/i)
  if (fenced) {
    return fenced[1].trim()
  }
  return trimmed.replace(/```(?:json)?/gi, "").trim()
}

function extractOutermostJsonObject(text: string): string | null {
  const firstBrace = text.indexOf("{")
  const lastBrace = text.lastIndexOf("}")
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    return null
  }
  return text.slice(firstBrace, lastBrace + 1)
}

function sanitizeIngredient(item: unknown): ExtractedIngredient | null {
  if (!isRecord(item)) return null
  const rawName = typeof item.name === "string" ? item.name.trim() : ""
  if (!rawName) return null

  const cleaned = cleanIngredientName(rawName) || displayName(rawName)
  if (cleaned.length < 2 || cleaned.length > MAX_INGREDIENT_NAME_LENGTH) {
    return null
  }

  let quantity: string | undefined
  if ("quantity" in item && typeof item.quantity === "string") {
    const trimmedQty = item.quantity.trim()
    if (trimmedQty.length > 0 && trimmedQty.length <= MAX_QUANTITY_LENGTH) {
      quantity = trimmedQty
    }
  }

  return {
    name: cleaned,
    ...(quantity !== undefined ? { quantity } : {}),
    raw: quantity ? `${quantity} ${cleaned}` : cleaned,
  }
}

export function parseGeneratedRecipesJson(
  rawText: string,
  requestedDishes: readonly string[]
): Map<string, ExtractedIngredient[]> {
  const result = new Map<string, ExtractedIngredient[]>()
  if (!rawText.trim() || requestedDishes.length === 0) return result

  const cleanedText = stripMarkdownFences(rawText)
  const jsonSlice = extractOutermostJsonObject(cleanedText)
  if (!jsonSlice) return result

  let parsed: unknown
  try {
    parsed = JSON.parse(jsonSlice)
  } catch {
    return result
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.recipes)) {
    return result
  }

  const exactLookup = new Map<string, string>()
  const normalizedLookup = new Map<string, string>()
  for (const dish of requestedDishes) {
    const trimmed = dish.trim()
    if (!trimmed) continue
    exactLookup.set(dish, dish)
    if (!exactLookup.has(trimmed)) {
      exactLookup.set(trimmed, dish)
    }
    const norm = normalizeName(trimmed)
    if (norm && !normalizedLookup.has(norm)) {
      normalizedLookup.set(norm, dish)
    }
  }

  for (const entry of parsed.recipes) {
    if (!isRecord(entry)) continue
    if (typeof entry.dish !== "string" || !Array.isArray(entry.ingredients)) continue

    const rawDish = entry.dish.trim()
    if (!rawDish) continue

    const matchedDish =
      exactLookup.get(entry.dish) ??
      exactLookup.get(rawDish) ??
      normalizedLookup.get(normalizeName(rawDish))
    if (!matchedDish) continue

    const seenNorms = new Set<string>()
    const sanitized: ExtractedIngredient[] = []

    for (const rawIng of entry.ingredients) {
      if (sanitized.length >= MAX_INGREDIENTS_PER_DISH) break
      const ing = sanitizeIngredient(rawIng)
      if (!ing) continue
      const norm = normalizeName(ing.name)
      if (!norm || seenNorms.has(norm)) continue
      seenNorms.add(norm)
      sanitized.push(ing)
    }

    result.set(matchedDish, sanitized)
  }

  return result
}

export function buildRecipePrompt(dishes: readonly string[]): string {
  const dishList = JSON.stringify(dishes)
  return `Tu es un assistant culinaire français. Pour chaque plat ou aliment de la liste suivante, donne une liste de 1 à 7 ingrédients essentiels et leurs quantités pour environ 4 personnes.
Règles strictes :
- Réponds UNIQUEMENT avec un objet JSON valide au format : {"recipes":[{"dish":"...","ingredients":[{"name":"...","quantity":"..."}]}]}
- Aucune étape de préparation, aucun commentaire, aucun markdown.
- Conserve EXACTEMENT la chaîne d'entrée dans le champ "dish", même si elle contient une faute de frappe OCR (déduis le plat visé pour les ingrédients).
- Pour TOUT plat réel ou aliment comestible (même simple comme "Haricots verts", "Pâtes", "Steak", "Salade verte", "Frites"), retourne TOUJOURS entre 1 et 7 ingrédients essentiels (ex: "Haricots verts" -> Haricots verts + Beurre/Ail, "Steak" -> Steak + Beurre). Ne retourne JAMAIS une liste vide pour un plat ou un aliment.
- Réserve STRICTEMENT "ingredients": [] aux mentions qui ne sont ni un plat cuisiné ni un aliment (uniquement des libellés comme "Restaurant", "Reste", "Pique-nique", "Invité").
- Noms d'ingrédients courts en français (ex: "Pommes de terre", "Crème fraîche"), quantités simples (ex: "400g", "20cl", "3").

Plats : ${dishList}`
}

function readGeminiJsonText(data: unknown): string {
  if (!isRecord(data) || !Array.isArray(data.candidates)) {
    throw new Error("Gemini n'a retourné aucune recette.")
  }
  const candidate: unknown = data.candidates[0]
  if (!isRecord(candidate) || !("finishReason" in candidate)) {
    throw new Error("La réponse de Gemini ne confirme pas la fin de la génération.")
  }
  if (candidate.finishReason !== "STOP") {
    throw new Error("Génération incomplète : Gemini a interrompu la réponse.")
  }
  if (!isRecord(candidate.content) || !Array.isArray(candidate.content.parts)) {
    throw new Error("Gemini n'a retourné aucune recette.")
  }

  const textParts: string[] = []
  for (const part of candidate.content.parts) {
    if (!isRecord(part)) continue
    if ("thought" in part && part.thought === true) continue
    if ("text" in part && typeof part.text === "string") {
      textParts.push(part.text)
    }
  }

  const combined = textParts.join("").trim()
  if (!combined) {
    throw new Error("Gemini n'a retourné aucun contenu exploitable.")
  }
  return combined
}

function readOpenAICompatibleText(data: unknown): string {
  if (!isRecord(data) || !Array.isArray(data.choices) || data.choices.length === 0) {
    throw new Error("Le fournisseur IA n'a retourné aucune recette.")
  }
  const choice: unknown = data.choices[0]
  if (!isRecord(choice) || !isRecord(choice.message)) {
    throw new Error("Réponse IA invalide.")
  }
  if (
    "finish_reason" in choice &&
    typeof choice.finish_reason === "string" &&
    choice.finish_reason !== "stop"
  ) {
    throw new Error("Réponse IA incomplète.")
  }
  if (typeof choice.message.content !== "string" || !choice.message.content.trim()) {
    throw new Error("Le fournisseur IA n'a retourné aucun texte.")
  }
  return choice.message.content.trim()
}

async function generateWithGeminiBatch(
  dishes: readonly string[],
  apiKey: string
): Promise<Map<string, ExtractedIngredient[]>> {
  const prompt = buildRecipePrompt(dishes)
  const models = ["gemini-3.5-flash", "gemini-3.8-flash"]
  let lastError = "Le service Gemini a échoué."

  for (const model of models) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              maxOutputTokens: 4096,
              temperature: 0.1,
              responseMimeType: "application/json",
            },
          }),
          signal: AbortSignal.timeout(20000),
        }
      )

      if (response.ok) {
        const data: unknown = await response.json()
        const rawText = readGeminiJsonText(data)
        return parseGeneratedRecipesJson(rawText, dishes)
      }

      if (response.status === 401 || response.status === 403) {
        lastError = "Clé Gemini refusée."
        break
      }
      lastError = `Gemini a répondu HTTP ${response.status}.`
    } catch (error: unknown) {
      lastError = error instanceof Error ? error.message : "Erreur Gemini."
    }
  }

  throw new Error(lastError)
}

async function generateWithGlmBatch(
  dishes: readonly string[],
  apiKey: string
): Promise<Map<string, ExtractedIngredient[]>> {
  const prompt = buildRecipePrompt(dishes)
  const models = ["glm-4.5-flash", "glm-4-flash"]
  let lastError = "Le service GLM a échoué."

  for (const model of models) {
    try {
      const response = await fetch("https://open.bigmodel.cn/api/paas/v4/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: prompt }],
          max_tokens: 3000,
          temperature: 0.1,
        }),
        signal: AbortSignal.timeout(20000),
      })

      if (response.ok) {
        const data: unknown = await response.json()
        const rawText = readOpenAICompatibleText(data)
        return parseGeneratedRecipesJson(rawText, dishes)
      }
      lastError = `GLM a répondu HTTP ${response.status}.`
    } catch (error: unknown) {
      lastError = error instanceof Error ? error.message : "Erreur GLM."
    }
  }

  throw new Error(lastError)
}

async function generateWithOpenAiBatch(
  dishes: readonly string[],
  apiKey: string
): Promise<Map<string, ExtractedIngredient[]>> {
  const prompt = buildRecipePrompt(dishes)
  const models = ["gpt-4o-mini", "gpt-4o"]
  let lastError = "Le service OpenAI a échoué."

  for (const model of models) {
    try {
      const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: prompt }],
          response_format: { type: "json_object" },
          max_tokens: 3000,
          temperature: 0.1,
        }),
        signal: AbortSignal.timeout(20000),
      })

      if (response.ok) {
        const data: unknown = await response.json()
        const rawText = readOpenAICompatibleText(data)
        return parseGeneratedRecipesJson(rawText, dishes)
      }
      if (response.status === 401 || response.status === 403) {
        lastError = "Clé OpenAI refusée."
        break
      }
      lastError = `OpenAI a répondu HTTP ${response.status}.`
    } catch (error: unknown) {
      lastError = error instanceof Error ? error.message : "Erreur OpenAI."
    }
  }

  throw new Error(lastError)
}

function buildFallbackRecipes(
  dishes: readonly string[],
  aiMap?: ReadonlyMap<string, ExtractedIngredient[]>
): Record<string, GeneratedDishRecipe> {
  const recipes: Record<string, GeneratedDishRecipe> = {}
  for (const dish of dishes) {
    const aiIngredients = aiMap?.get(dish)
    if (aiIngredients && aiIngredients.length > 0) {
      recipes[dish] = {
        dish,
        ingredients: aiIngredients,
        recipeSource: "ai",
      }
      continue
    }

    const defaultIngredients = getDefaultRecipeForDish(dish)
    recipes[dish] = {
      dish,
      ingredients: defaultIngredients,
      recipeSource: defaultIngredients.length > 0 ? "default" : "none",
    }
  }
  return recipes
}

function chunkDishes(dishes: readonly string[], size: number): string[][] {
  const batches: string[][] = []
  for (let i = 0; i < dishes.length; i += size) {
    batches.push(dishes.slice(i, i + size))
  }
  return batches
}

function resolveEnv(env?: RecipeGeneratorEnv): RecipeGeneratorEnv {
  if (env) return env
  return {
    CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
    CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GLM_API_KEY: process.env.GLM_API_KEY,
    ZHIPU_API_KEY: process.env.ZHIPU_API_KEY,
    ZAI_API_KEY: process.env.ZAI_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  }
}

async function runBatchesWithProvider(
  batches: readonly string[][],
  runner: (batch: readonly string[]) => Promise<Map<string, ExtractedIngredient[]>>
): Promise<{
  merged: Map<string, ExtractedIngredient[]>
  succeededCount: number
  lastError?: string
}> {
  const settled = await Promise.allSettled(batches.map((batch) => runner(batch)))
  const merged = new Map<string, ExtractedIngredient[]>()
  let succeededCount = 0
  let lastError: string | undefined

  for (const item of settled) {
    if (item.status === "fulfilled") {
      succeededCount++
      for (const [dish, ingredients] of item.value.entries()) {
        merged.set(dish, ingredients)
      }
    } else {
      lastError = item.reason instanceof Error ? item.reason.message : "Erreur IA inconnue."
    }
  }

  return { merged, succeededCount, lastError }
}

export async function generateBasicRecipesWithFallback(
  dishNames: readonly string[],
  env?: RecipeGeneratorEnv
): Promise<GenerateRecipesResult> {
  const uniqueDishes: string[] = []
  const seenNorms = new Set<string>()

  for (const raw of dishNames) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const norm = normalizeName(trimmed)
    if (!norm || seenNorms.has(norm)) continue
    seenNorms.add(norm)
    uniqueDishes.push(trimmed)
    if (uniqueDishes.length >= MAX_DISHES) break
  }

  if (uniqueDishes.length === 0) {
    return { recipes: {}, provider: "fallback" }
  }

  const resolvedEnv = resolveEnv(env)
  const batches = chunkDishes(uniqueDishes, BATCH_SIZE)

  // 1. Mode Cloudflare exclusif si l'une des variables Cloudflare est définie
  if (
    resolvedEnv.CLOUDFLARE_API_TOKEN !== undefined ||
    resolvedEnv.CLOUDFLARE_ACCOUNT_ID !== undefined
  ) {
    const apiToken = resolvedEnv.CLOUDFLARE_API_TOKEN?.trim()
    const accountId = resolvedEnv.CLOUDFLARE_ACCOUNT_ID?.trim()
    if (!apiToken || !accountId) {
      return {
        recipes: buildFallbackRecipes(uniqueDishes),
        provider: "fallback",
        fallbackReason:
          "Configuration Cloudflare incomplète : renseignez CLOUDFLARE_API_TOKEN et CLOUDFLARE_ACCOUNT_ID.",
      }
    }

    const { merged, succeededCount, lastError } = await runBatchesWithProvider(
      batches,
      async (batch) => {
        const rawText = await generateCloudflareText({
          prompt: buildRecipePrompt(batch),
          accountId,
          apiToken,
          signal: AbortSignal.timeout(25000),
          maxCompletionTokens: 2500,
          temperature: 0.1,
        })
        return parseGeneratedRecipesJson(rawText, batch)
      }
    )

    if (succeededCount > 0) {
      return {
        recipes: buildFallbackRecipes(uniqueDishes, merged),
        provider: "cloudflare",
        ...(lastError ? { fallbackReason: lastError } : {}),
      }
    }

    return {
      recipes: buildFallbackRecipes(uniqueDishes),
      provider: "fallback",
      fallbackReason: lastError ?? "Le service IA Cloudflare est indisponible.",
    }
  }

  // 2. Cascade Gemini -> GLM -> OpenAI
  const geminiKey = resolvedEnv.GEMINI_API_KEY?.trim()
  const glmKey = (
    resolvedEnv.GLM_API_KEY ||
    resolvedEnv.ZHIPU_API_KEY ||
    resolvedEnv.ZAI_API_KEY
  )?.trim()
  const openaiKey = resolvedEnv.OPENAI_API_KEY?.trim()

  if (!geminiKey && !glmKey && !openaiKey) {
    return {
      recipes: buildFallbackRecipes(uniqueDishes),
      provider: "fallback",
      fallbackReason: "Aucune clé IA configurée.",
    }
  }

  let lastReason: string | undefined

  if (geminiKey) {
    const { merged, succeededCount, lastError } = await runBatchesWithProvider(
      batches,
      (batch) => generateWithGeminiBatch(batch, geminiKey)
    )
    if (succeededCount > 0) {
      return {
        recipes: buildFallbackRecipes(uniqueDishes, merged),
        provider: "gemini",
        ...(lastError ? { fallbackReason: lastError } : {}),
      }
    }
    lastReason = lastError
  }

  if (glmKey) {
    const { merged, succeededCount, lastError } = await runBatchesWithProvider(
      batches,
      (batch) => generateWithGlmBatch(batch, glmKey)
    )
    if (succeededCount > 0) {
      return {
        recipes: buildFallbackRecipes(uniqueDishes, merged),
        provider: "glm",
        ...(lastError ? { fallbackReason: lastError } : {}),
      }
    }
    lastReason = lastError
  }

  if (openaiKey) {
    const { merged, succeededCount, lastError } = await runBatchesWithProvider(
      batches,
      (batch) => generateWithOpenAiBatch(batch, openaiKey)
    )
    if (succeededCount > 0) {
      return {
        recipes: buildFallbackRecipes(uniqueDishes, merged),
        provider: "openai",
        ...(lastError ? { fallbackReason: lastError } : {}),
      }
    }
    lastReason = lastError
  }

  return {
    recipes: buildFallbackRecipes(uniqueDishes),
    provider: "fallback",
    fallbackReason: lastReason ?? "Aucun fournisseur IA n'a pu générer les recettes.",
  }
}
