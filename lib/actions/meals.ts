"use server"

import {
  createMeals as createMealsDomain,
  deleteAllMeals as deleteAllMealsDomain,
  deleteMeal as deleteMealDomain,
  getMeal as getMealDomain,
  getMealsNeedingIngredients,
  listMeals as listMealsDomain,
  listMealsByIds as listMealsByIdsDomain,
  listPersonalMeals as listPersonalMealsDomain,
  mergeMeals as mergeMealsDomain,
  setMealBigMeal as setMealBigMealDomain,
  upsertMeal as upsertMealDomain,
  copyMeal as copyMealDomain,
  type MealOrigin,
  type MealScope,
  type MealWithIngredients,
  type UpsertMealIngredientInput,
} from "@/lib/domain/meals"
import { displayName, normalizeName } from "@/lib/ingredients"
import { generateBasicRecipesWithFallback } from "@/lib/ai/recipe-generator"
import { requireScopedContext, revalidateApp } from "@/lib/actions/session"
import { getCurrentIdentity } from "@/lib/accounts/identity"
import { getMyFamily } from "@/lib/domain/families"

function toMealScope(
  scope: { type: "personal" | "family"; familyId: string | null },
  authUid: string
): MealScope {
  if (scope.type === "family" && scope.familyId) {
    return { type: "family", familyId: scope.familyId, userId: authUid }
  }
  return { type: "personal", userId: authUid }
}

export async function listMeals(): Promise<MealWithIngredients[]> {
  const { supabase, authUid, scope } = await requireScopedContext()
  return listMealsDomain(supabase, toMealScope(scope, authUid))
}

export async function listPersonalMeals(): Promise<MealWithIngredients[]> {
  const { supabase, authUid } = await requireScopedContext()
  return listPersonalMealsDomain(supabase, authUid)
}

export async function listFamilyMeals(): Promise<MealWithIngredients[]> {
  const { supabase, authUid } = await requireScopedContext()
  const familyInfo = await getMyFamily(supabase, authUid)
  if (!familyInfo) return []
  return listMealsDomain(supabase, {
    type: "family",
    familyId: familyInfo.family.id,
    userId: authUid,
  })
}

export async function getMeal(id: string): Promise<MealWithIngredients | null> {
  const { supabase, authUid, scope } = await requireScopedContext()
  return getMealDomain(supabase, toMealScope(scope, authUid), id)
}

export async function upsertMeal(input: {
  id?: string
  name: string
  ingredientNames: UpsertMealIngredientInput[]
  isBigMeal?: boolean
}): Promise<MealWithIngredients> {
  const { supabase, authUid, scope } = await requireScopedContext()
  const meal = await upsertMealDomain(supabase, toMealScope(scope, authUid), {
    ...input,
    origin: "user",
  })
  await revalidateApp()
  return meal
}

export async function setMealBigMealAction(input: {
  mealId: string
  isBigMeal: boolean
}): Promise<{ id: string; isBigMeal: boolean }> {
  const { supabase, authUid, scope } = await requireScopedContext()
  const result = await setMealBigMealDomain(
    supabase,
    toMealScope(scope, authUid),
    input
  )
  await revalidateApp()
  return result
}

export async function batchCreateMealsAction(
  meals: {
    name: string
    ingredientNames: UpsertMealIngredientInput[]
    isBigMeal?: boolean
  }[]
): Promise<MealWithIngredients[]> {
  if (meals.length === 0) return []
  const { supabase, authUid, scope } = await requireScopedContext()
  const mealScope = toMealScope(scope, authUid)

  const createdMeals: MealWithIngredients[] = []
  for (const item of meals) {
    const meal = await upsertMealDomain(supabase, mealScope, {
      name: item.name,
      ingredientNames: item.ingredientNames,
      origin: "ai",
      isBigMeal: item.isBigMeal,
    })
    createdMeals.push(meal)
  }

  revalidateApp()
  return createdMeals
}

export async function commitReviewedIdeasAction(input: {
  toCreate: {
    name: string
    ingredientNames: UpsertMealIngredientInput[]
    origin?: MealOrigin
    isBigMeal?: boolean
  }[]
  toUpdate: {
    id: string
    name: string
    ingredientNames: UpsertMealIngredientInput[]
    isBigMeal?: boolean
  }[]
}): Promise<{
  createdCount: number
  updatedCount: number
  meals: MealWithIngredients[]
}> {
  const { supabase, authUid, scope } = await requireScopedContext()
  const mealScope = toMealScope(scope, authUid)

  for (const item of input.toUpdate) {
    const cleanName = displayName(item.name)
    if (!item.id.trim() || !cleanName || cleanName.length > 80) {
      throw new Error("NAME_REQUIRED")
    }
  }
  for (const item of input.toCreate) {
    const cleanName = displayName(item.name)
    if (!cleanName || cleanName.length > 80) {
      throw new Error("NAME_REQUIRED")
    }
  }

  if (input.toCreate.length === 0 && input.toUpdate.length === 0) {
    return { createdCount: 0, updatedCount: 0, meals: [] }
  }

  const meals: MealWithIngredients[] = []
  for (const item of input.toUpdate) {
    const updated = await upsertMealDomain(supabase, mealScope, {
      id: item.id,
      name: item.name,
      ingredientNames: item.ingredientNames,
      ...(item.isBigMeal !== undefined ? { isBigMeal: item.isBigMeal } : {}),
    })
    meals.push(updated)
  }

  if (input.toCreate.length > 0) {
    const createdRefs = await createMealsDomain(
      supabase,
      mealScope,
      input.toCreate.map((item) => ({
        name: item.name,
        ingredientNames: item.ingredientNames,
        origin: item.origin ?? "ai",
        isBigMeal: item.isBigMeal,
      })),
      { allowDuplicates: true }
    )
    const createdMeals = await listMealsByIdsDomain(
      supabase,
      mealScope,
      createdRefs.map((ref) => ref.id)
    )
    meals.push(...createdMeals)
  }

  revalidateApp()
  return {
    createdCount: input.toCreate.length,
    updatedCount: input.toUpdate.length,
    meals,
  }
}

export async function fillMissingRecipesBatchAction(
  mealIds: string[]
): Promise<{
  updatedCount: number
  skippedNames: string[]
  provider: "cloudflare" | "gemini" | "glm" | "openai" | "fallback"
  fallbackReason?: string
}> {
  const { supabase, authUid, scope } = await requireScopedContext()
  const mealScope = toMealScope(scope, authUid)

  const uniqueIds: string[] = []
  const seenIds = new Set<string>()
  for (const rawId of mealIds) {
    const id = typeof rawId === "string" ? rawId.trim() : ""
    if (!id || seenIds.has(id)) continue
    seenIds.add(id)
    uniqueIds.push(id)
    if (uniqueIds.length >= 40) break
  }

  if (uniqueIds.length === 0) {
    return { updatedCount: 0, skippedNames: [], provider: "fallback" }
  }

  const loaded = await listMealsByIdsDomain(supabase, mealScope, uniqueIds)
  const targets = getMealsNeedingIngredients(loaded)
  if (targets.length === 0) {
    return { updatedCount: 0, skippedNames: [], provider: "fallback" }
  }

  const generated = await generateBasicRecipesWithFallback(
    targets.map((meal) => meal.name)
  )

  const byNormalizedDish = new Map(
    Object.entries(generated.recipes).map(([dish, recipe]) => [
      normalizeName(dish),
      recipe,
    ])
  )

  let updatedCount = 0
  const skippedNames: string[] = []

  for (const meal of targets) {
    const recipe =
      generated.recipes[meal.name] ??
      generated.recipes[meal.name.trim()] ??
      byNormalizedDish.get(normalizeName(meal.name))

    if (recipe && recipe.ingredients.length > 0) {
      await upsertMealDomain(supabase, mealScope, {
        id: meal.id,
        name: meal.name,
        ingredientNames: recipe.ingredients.map((ing) => ({
          name: ing.name,
          quantity: ing.quantity ?? null,
        })),
        isBigMeal: meal.isBigMeal,
      })
      updatedCount += 1
    } else {
      skippedNames.push(meal.name)
    }
  }

  if (updatedCount > 0) {
    revalidateApp()
  }

  return {
    updatedCount,
    skippedNames,
    provider: generated.provider,
    ...(generated.fallbackReason
      ? { fallbackReason: generated.fallbackReason }
      : {}),
  }
}

export async function mergeMealsAction(input: {
  keepMealId: string
  discardMealId: string
}): Promise<{ keptMeal: MealWithIngredients; reassignedSlotsCount: number }> {
  const { supabase, authUid, scope } = await requireScopedContext()
  const result = await mergeMealsDomain(
    supabase,
    toMealScope(scope, authUid),
    input
  )
  revalidateApp()
  return result
}

export async function deleteMeal(id: string): Promise<void> {
  const { supabase, authUid, scope } = await requireScopedContext()
  await deleteMealDomain(supabase, toMealScope(scope, authUid), id)
  revalidateApp()
}

export async function deleteAllMealsAction(): Promise<{ count: number }> {
  const { supabase, authUid, scope } = await requireScopedContext()
  const count = await deleteAllMealsDomain(supabase, toMealScope(scope, authUid))
  revalidateApp()
  return { count }
}

export async function copyMealAction(input: {
  mealId: string
  target: "family" | "personal"
}): Promise<MealWithIngredients> {
  const { supabase, authUid, scope } = await requireScopedContext()
  if (input.target === "family" && (!scope.familyId || scope.type !== "family")) {
    throw new Error("Aucun groupe familial actif")
  }

  const identity = await getCurrentIdentity()
  const authorName = identity?.name || identity?.email || "Membre"

  const targetScope: MealScope =
    input.target === "family"
      ? { type: "family", familyId: scope.familyId!, userId: authUid, authorName }
      : { type: "personal", userId: authUid }

  const meal = await copyMealDomain(
    supabase,
    input.mealId,
    targetScope,
    authorName
  )
  revalidateApp()
  return meal
}

export async function importPersonalMealsAction(input: {
  mealIds: string[]
}): Promise<MealWithIngredients[]> {
  const { supabase, authUid, scope } = await requireScopedContext()
  if (!scope.familyId) {
    throw new Error("Aucun groupe familial actif")
  }

  const identity = await getCurrentIdentity()
  const authorName = identity?.name || identity?.email || "Membre"
  const targetScope: MealScope = {
    type: "family",
    familyId: scope.familyId,
    userId: authUid,
    authorName,
  }

  const imported: MealWithIngredients[] = []
  for (const mealId of input.mealIds) {
    const meal = await copyMealDomain(supabase, mealId, targetScope, authorName)
    imported.push(meal)
  }

  revalidateApp()
  return imported
}

export async function importFamilyMealsAction(input: {
  mealIds: string[]
}): Promise<MealWithIngredients[]> {
  const { supabase, authUid } = await requireScopedContext()
  const identity = await getCurrentIdentity()
  const authorName = identity?.name || identity?.email || "Personnel"
  const targetScope: MealScope = {
    type: "personal",
    userId: authUid,
  }

  const imported: MealWithIngredients[] = []
  for (const mealId of input.mealIds) {
    const meal = await copyMealDomain(supabase, mealId, targetScope, authorName)
    imported.push(meal)
  }

  revalidateApp()
  return imported
}
