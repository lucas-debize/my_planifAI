import type { ReviewRecipeInput } from "@/lib/domain/import-review"
import type { MealOrigin, MealWithIngredients } from "@/lib/domain/meals"
import { displayName, normalizeName } from "@/lib/ingredients"

export const MEALS_EXPORT_FORMAT = "planifia-ideas" as const
export const MEALS_EXPORT_VERSION = 1 as const
export const MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024
export const MAX_IMPORT_MEALS = 500
export const MAX_IMPORT_INGREDIENTS_PER_MEAL = 60

export type ExportedMealIngredient = {
  name: string
  quantity: string | null
}

export type ExportedMeal = {
  name: string
  origin: MealOrigin
  isBigMeal?: boolean
  ingredients: ExportedMealIngredient[]
}

export type MealsExportPayload = {
  format: typeof MEALS_EXPORT_FORMAT
  version: typeof MEALS_EXPORT_VERSION
  exportedAt: string
  scope: "personal" | "family"
  scopeName?: string
  mealsCount: number
  meals: ExportedMeal[]
}

export type MealsExportOptions = {
  scope: "personal" | "family"
  scopeName?: string
  exportedAt?: Date
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function formatDateFr(date: Date): string {
  const dd = String(date.getDate()).padStart(2, "0")
  const mm = String(date.getMonth() + 1).padStart(2, "0")
  const yyyy = String(date.getFullYear())
  return `${dd}/${mm}/${yyyy}`
}

function formatDateIso(date: Date): string {
  const yyyy = String(date.getFullYear())
  const mm = String(date.getMonth() + 1).padStart(2, "0")
  const dd = String(date.getDate()).padStart(2, "0")
  return `${yyyy}-${mm}-${dd}`
}

export function buildMealsExportPayload(
  meals: readonly MealWithIngredients[],
  options: MealsExportOptions
): MealsExportPayload {
  const exportedAt = (options.exportedAt ?? new Date()).toISOString()
  const sorted = [...meals].sort((a, b) => a.name.localeCompare(b.name, "fr"))
  const exportedMeals: ExportedMeal[] = sorted.map((meal) => ({
    name: meal.name,
    origin: meal.origin,
    ...(meal.isBigMeal ? { isBigMeal: true } : {}),
    ingredients: meal.ingredients.map((ingredient) => ({
      name: ingredient.name,
      quantity: ingredient.quantity ?? null,
    })),
  }))

  const trimmedScopeName = options.scopeName?.trim()
  const payload: MealsExportPayload = {
    format: MEALS_EXPORT_FORMAT,
    version: MEALS_EXPORT_VERSION,
    exportedAt,
    scope: options.scope,
    ...(trimmedScopeName ? { scopeName: trimmedScopeName } : {}),
    mealsCount: exportedMeals.length,
    meals: exportedMeals,
  }
  return payload
}

export function serializeMealsToJson(
  meals: readonly MealWithIngredients[],
  options: MealsExportOptions
): string {
  return JSON.stringify(buildMealsExportPayload(meals, options), null, 2)
}

export function serializeMealsToText(
  meals: readonly MealWithIngredients[],
  options: MealsExportOptions
): string {
  const exportedDate = options.exportedAt ?? new Date()
  const payload = buildMealsExportPayload(meals, {
    ...options,
    exportedAt: exportedDate,
  })
  const trimmedScopeName = options.scopeName?.trim()
  const scopeTitle =
    options.scope === "personal"
      ? "Mes idées de repas"
      : trimmedScopeName
        ? `Idées de repas (${trimmedScopeName})`
        : "Idées de repas du groupe"

  const header = [
    `# ${scopeTitle} — PlanifIA (${payload.mealsCount} plat${payload.mealsCount > 1 ? "s" : ""})`,
    `Exporté le ${formatDateFr(exportedDate)}`,
  ].join("\n")

  const blocks = payload.meals.map((meal) => {
    const titleLine = `=== PLAT : ${meal.name} ===`
    if (meal.ingredients.length === 0) {
      return `${titleLine}\n(Aucun ingrédient renseigné)`
    }
    const ingredientLines = meal.ingredients.map((ingredient) => {
      const qty = ingredient.quantity?.trim()
      return qty ? `- ${qty} ${ingredient.name}` : `- ${ingredient.name}`
    })
    return `${titleLine}\nIngrédients :\n${ingredientLines.join("\n")}`
  })

  if (blocks.length === 0) return header
  return `${header}\n\n${blocks.join("\n\n")}`
}

export function buildExportFilename(
  extension: "json" | "txt",
  options: { scope: "personal" | "family"; scopeName?: string; date?: Date }
): string {
  const scopeSlug = options.scope === "family" ? "famille" : "perso"
  const dateStr = formatDateIso(options.date ?? new Date())
  return `planifia-idees-${scopeSlug}-${dateStr}.${extension}`
}

export function parseMealsImportJson(rawJson: string): ReviewRecipeInput[] {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    throw new Error("Le fichier sélectionné n'est pas un JSON valide.")
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    throw new Error("Le fichier sélectionné n'est pas un JSON valide.")
  }

  if (!isPlainRecord(parsed)) {
    throw new Error("Ce fichier n'est pas une sauvegarde PlanifIA reconnue.")
  }

  if (
    "format" in parsed &&
    parsed.format !== undefined &&
    parsed.format !== MEALS_EXPORT_FORMAT
  ) {
    throw new Error("Ce fichier n'est pas une sauvegarde PlanifIA reconnue.")
  }

  if (
    "version" in parsed &&
    typeof parsed.version === "number" &&
    parsed.version > MEALS_EXPORT_VERSION
  ) {
    throw new Error(
      "Cette version de sauvegarde n'est pas supportée par cette version de PlanifIA."
    )
  }

  if (!("meals" in parsed) || !Array.isArray(parsed.meals)) {
    throw new Error("Ce fichier n'est pas une sauvegarde PlanifIA reconnue.")
  }

  if (parsed.meals.length > MAX_IMPORT_MEALS) {
    throw new Error(
      "La sauvegarde contient trop de recettes (maximum 500 plats par import)."
    )
  }

  const results: ReviewRecipeInput[] = []

  for (const entry of parsed.meals) {
    if (!isPlainRecord(entry)) continue
    if (typeof entry.name !== "string") continue

    const title = displayName(entry.name).slice(0, 80).trim()
    if (!title) continue

    const origin: MealOrigin = entry.origin === "ai" ? "ai" : "user"
    const detailedIngredients: { name: string; quantity?: string }[] = []

    if (Array.isArray(entry.ingredients)) {
      const seenNorms = new Set<string>()
      for (const rawIng of entry.ingredients) {
        if (detailedIngredients.length >= MAX_IMPORT_INGREDIENTS_PER_MEAL) {
          break
        }

        let rawName: string
        let rawQuantity: string | undefined

        if (typeof rawIng === "string") {
          rawName = rawIng
        } else if (isPlainRecord(rawIng) && typeof rawIng.name === "string") {
          rawName = rawIng.name
          if (typeof rawIng.quantity === "string") {
            rawQuantity = rawIng.quantity
          }
        } else {
          continue
        }

        const cleanName = displayName(rawName).slice(0, 80).trim()
        const norm = normalizeName(cleanName)
        if (!norm || seenNorms.has(norm)) continue
        seenNorms.add(norm)

        const cleanQty = rawQuantity?.trim().slice(0, 40).trim()
        if (cleanQty) {
          detailedIngredients.push({ name: cleanName, quantity: cleanQty })
        } else {
          detailedIngredients.push({ name: cleanName })
        }
      }
    }

    results.push({
      title,
      detailedIngredients,
      recipeSource: detailedIngredients.length > 0 ? "extracted" : "none",
      occurrences: 1,
      origin,
      ...(entry.isBigMeal === true ? { isBigMeal: true } : {}),
    })
  }

  if (results.length === 0) {
    throw new Error(
      "Aucune recette valide trouvée dans ce fichier de sauvegarde."
    )
  }

  return results
}
