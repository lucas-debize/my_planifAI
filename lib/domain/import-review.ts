import { normalizeName } from "@/lib/ingredients"
import {
  areMealNamesSimilar,
  computeMealSimilarityScore,
  findBestSimilarMeal,
} from "@/lib/domain/meal-similarity"
import type { MealOrigin, MealWithIngredients } from "@/lib/domain/meals"

export type ReviewRecipeSource = "ai" | "default" | "extracted" | "none"

export type ReviewStep = "reunite_and_edit" | "resolve_conflicts"

export type ReviewIngredient = {
  name: string
  quantity?: string
}

export type ReviewDraftItem = {
  id: string
  title: string
  ingredients: ReviewIngredient[]
  recipeSource: ReviewRecipeSource
  included: boolean
  sourceGroupId?: string
  sourceGroupLabel?: string
  occurrences: number
  mergedFrom?: ReviewDraftItem[]
  origin?: MealOrigin
  isBigMeal?: boolean
}

export type ReviewRecipeInput = {
  title: string
  detailedIngredients: { name: string; quantity?: string }[]
  isDefaultRecipe?: boolean
  recipeSource?: ReviewRecipeSource
  sourceGroupId?: string
  sourceGroupLabel?: string
  occurrences?: number
  origin?: MealOrigin
  isBigMeal?: boolean
}

export type IntraScanDecision = "keep_first" | "replace_with_second" | "keep_both"

export type CatalogDecision = "keep_existing" | "replace_existing" | "keep_both"

export type ImportConflict =
  | {
      kind: "intra_scan"
      key: string
      firstItemId: string
      secondItemId: string
      score: number
    }
  | {
      kind: "catalog"
      key: string
      itemId: string
      existingMeal: MealWithIngredients
      score: number
    }

export type ImportDecisions = Record<string, IntraScanDecision | CatalogDecision>

export type ImportCommitPlan = {
  toCreate: {
    name: string
    ingredientNames: { name: string; quantity?: string | null }[]
    origin?: MealOrigin
    isBigMeal?: boolean
  }[]
  toUpdate: {
    id: string
    name: string
    ingredientNames: { name: string; quantity?: string | null }[]
    isBigMeal?: boolean
  }[]
  skippedCount: number
}

function isIntraScanDecision(value: unknown): value is IntraScanDecision {
  return (
    value === "keep_first" ||
    value === "replace_with_second" ||
    value === "keep_both"
  )
}

function isCatalogDecision(value: unknown): value is CatalogDecision {
  return (
    value === "keep_existing" ||
    value === "replace_existing" ||
    value === "keep_both"
  )
}

function deriveRecipeSource(meal: ReviewRecipeInput): ReviewRecipeSource {
  if (meal.recipeSource) return meal.recipeSource
  if (meal.isDefaultRecipe) return "default"
  if (meal.detailedIngredients.length > 0) return "ai"
  return "none"
}

export function createReviewDraftItems(
  meals: readonly ReviewRecipeInput[]
): ReviewDraftItem[] {
  return meals.map((meal, index) => {
    const item: ReviewDraftItem = {
      id: `draft-${index}`,
      title: meal.title,
      ingredients: meal.detailedIngredients.map((ing) =>
        ing.quantity !== undefined
          ? { name: ing.name, quantity: ing.quantity }
          : { name: ing.name }
      ),
      recipeSource: deriveRecipeSource(meal),
      included: true,
      occurrences: meal.occurrences ?? 1,
    }
    if (meal.sourceGroupId !== undefined) {
      item.sourceGroupId = meal.sourceGroupId
    }
    if (meal.sourceGroupLabel !== undefined) {
      item.sourceGroupLabel = meal.sourceGroupLabel
    }
    if (meal.origin !== undefined) {
      item.origin = meal.origin
    }
    if (meal.isBigMeal === true) {
      item.isBigMeal = true
    }
    return item
  })
}

export function getEffectiveReviewStep(
  requestedStep: ReviewStep,
  conflictCount: number
): ReviewStep {
  if (conflictCount <= 0) return "reunite_and_edit"
  return requestedStep
}

export function pruneDecisionsForItems(
  items: readonly ReviewDraftItem[],
  decisions: ImportDecisions
): ImportDecisions {
  const validIds = new Set(items.map((item) => item.id))
  const next: ImportDecisions = {}
  for (const [key, decision] of Object.entries(decisions)) {
    const parts = key.split(":")
    if (parts.length !== 3) continue
    const [prefix, firstId, secondId] = parts
    if (prefix === "intra") {
      if (validIds.has(firstId) && validIds.has(secondId)) {
        next[key] = decision
      }
    } else if (prefix === "catalog") {
      if (validIds.has(firstId)) {
        next[key] = decision
      }
    }
  }
  return next
}

export function clearDecisionsForItemIds(
  itemIds: readonly string[],
  decisions: ImportDecisions
): ImportDecisions {
  const cleared = new Set(itemIds)
  if (cleared.size === 0) return { ...decisions }
  const next: ImportDecisions = {}
  for (const [key, decision] of Object.entries(decisions)) {
    const parts = key.split(":")
    if (parts.length === 3) {
      const [prefix, firstId, secondId] = parts
      if (
        prefix === "intra" &&
        (cleared.has(firstId) || cleared.has(secondId))
      ) {
        continue
      }
      if (prefix === "catalog" && cleared.has(firstId)) {
        continue
      }
    }
    next[key] = decision
  }
  return next
}

export function detectImportConflicts(
  items: readonly ReviewDraftItem[],
  existingMeals: readonly MealWithIngredients[],
  decisions: ImportDecisions
): ImportConflict[] {
  const conflicts: ImportConflict[] = []
  const activeItems = items.filter(
    (item) => item.included && item.title.trim().length > 0
  )

  const droppedIds = new Set<string>()
  const survivingEarlier: ReviewDraftItem[] = []

  // Step A: intra_scan conflicts
  for (const itemB of activeItems) {
    let bestIndex = -1
    let bestScore = -1

    for (let i = 0; i < survivingEarlier.length; i++) {
      const itemA = survivingEarlier[i]
      if (!areMealNamesSimilar(itemA.title, itemB.title)) continue
      const score = computeMealSimilarityScore(itemA.title, itemB.title)
      if (score > bestScore) {
        bestScore = score
        bestIndex = i
      }
    }

    if (bestIndex >= 0) {
      const itemA = survivingEarlier[bestIndex]
      const key = `intra:${itemA.id}:${itemB.id}`
      conflicts.push({
        kind: "intra_scan",
        key,
        firstItemId: itemA.id,
        secondItemId: itemB.id,
        score: bestScore,
      })

      const decision = decisions[key]
      if (decision === "keep_first") {
        droppedIds.add(itemB.id)
      } else if (decision === "replace_with_second") {
        droppedIds.add(itemA.id)
        survivingEarlier[bestIndex] = itemB
      } else if (decision === "keep_both") {
        survivingEarlier.push(itemB)
      }
      // If undefined, keep itemA in survivingEarlier and defer itemB until resolved.
    } else {
      survivingEarlier.push(itemB)
    }
  }

  // Step B: catalog conflicts for surviving items
  const existingList = [...existingMeals]
  for (const item of survivingEarlier) {
    if (droppedIds.has(item.id)) continue
    const match = findBestSimilarMeal(item.title, existingList)
    if (!match) continue
    const score = computeMealSimilarityScore(item.title, match.name)
    conflicts.push({
      kind: "catalog",
      key: `catalog:${item.id}:${match.id}`,
      itemId: item.id,
      existingMeal: match,
      score,
    })
  }

  return conflicts
}

export function countUnresolvedConflicts(
  conflicts: readonly ImportConflict[],
  decisions: ImportDecisions
): number {
  let unresolved = 0
  for (const conflict of conflicts) {
    const decision = decisions[conflict.key]
    if (conflict.kind === "intra_scan") {
      if (!isIntraScanDecision(decision)) unresolved += 1
    } else {
      if (!isCatalogDecision(decision)) unresolved += 1
    }
  }
  return unresolved
}

function mergeIngredients(
  selected: readonly ReviewDraftItem[]
): ReviewIngredient[] {
  const byNorm = new Map<string, ReviewIngredient>()
  const result: ReviewIngredient[] = []

  for (const item of selected) {
    for (const ing of item.ingredients) {
      const norm = normalizeName(ing.name)
      if (!norm) continue
      const existing = byNorm.get(norm)
      if (existing) {
        if (!existing.quantity && ing.quantity) {
          existing.quantity = ing.quantity
        }
        continue
      }
      const next: ReviewIngredient =
        ing.quantity !== undefined
          ? { name: ing.name, quantity: ing.quantity }
          : { name: ing.name }
      byNorm.set(norm, next)
      result.push(next)
    }
  }

  return result
}

function mergeRecipeSource(
  selected: readonly ReviewDraftItem[],
  ingredientCount: number
): ReviewRecipeSource {
  if (ingredientCount === 0) return "none"
  if (selected.some((item) => item.recipeSource === "extracted")) return "extracted"
  if (selected.some((item) => item.recipeSource === "ai")) return "ai"
  if (selected.some((item) => item.recipeSource === "default")) return "default"
  return "none"
}

export function reuniteReviewItems(
  items: readonly ReviewDraftItem[],
  itemIds: readonly string[],
  customTitle?: string
): { items: ReviewDraftItem[]; mergedItemId: string } {
  const selectedIdSet = new Set(itemIds)
  const selected: ReviewDraftItem[] = []
  let earliestIndex = -1

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    if (selectedIdSet.has(item.id)) {
      if (earliestIndex === -1) earliestIndex = i
      selected.push(item)
    }
  }

  if (selected.length < 2) {
    throw new Error("REUNITE_REQUIRES_AT_LEAST_TWO_ITEMS")
  }

  const firstGroupId = selected[0].sourceGroupId
  const allShareGroup =
    Boolean(firstGroupId) &&
    selected.every((item) => item.sourceGroupId === firstGroupId)
  const otherHasSameGroup =
    allShareGroup &&
    items.some(
      (item) =>
        !selectedIdSet.has(item.id) && item.sourceGroupId === firstGroupId
    )
  const groupLabel = allShareGroup
    ? selected.find((item) => item.sourceGroupLabel?.trim())?.sourceGroupLabel?.trim()
    : undefined

  const trimmedCustom = customTitle?.trim()
  let resolvedTitle: string
  if (trimmedCustom) {
    resolvedTitle = trimmedCustom
  } else if (allShareGroup && !otherHasSameGroup && groupLabel) {
    resolvedTitle = groupLabel
  } else {
    resolvedTitle = selected
      .map((item) => item.title.trim())
      .filter((t) => t.length > 0)
      .join(" / ")
  }
  resolvedTitle = resolvedTitle.slice(0, 80).trim()

  const mergedIngredients = mergeIngredients(selected)
  const existingIds = new Set(items.map((item) => item.id))
  const baseMergedId = `merged-${selected.map((item) => item.id).join("+")}`
  let mergedItemId = baseMergedId
  let suffix = 2
  while (existingIds.has(mergedItemId)) {
    mergedItemId = `${baseMergedId}-${suffix}`
    suffix += 1
  }

  const mergedItem: ReviewDraftItem = {
    id: mergedItemId,
    title: resolvedTitle,
    ingredients: mergedIngredients,
    recipeSource: mergeRecipeSource(selected, mergedIngredients.length),
    included: true,
    occurrences: 1,
    mergedFrom: selected.map((item) => ({
      ...item,
      ingredients: item.ingredients.map((ing) => ({ ...ing })),
    })),
  }

  if (allShareGroup && firstGroupId) {
    mergedItem.sourceGroupId = firstGroupId
    if (groupLabel) {
      mergedItem.sourceGroupLabel = groupLabel
    }
  }

  if (selected.some((item) => item.origin !== undefined)) {
    mergedItem.origin = selected.some((item) => item.origin === "user")
      ? "user"
      : "ai"
  }

  if (selected.some((item) => item.isBigMeal === true)) {
    mergedItem.isBigMeal = true
  }

  const nextItems: ReviewDraftItem[] = []
  for (let i = 0; i < items.length; i++) {
    if (i === earliestIndex) {
      nextItems.push(mergedItem)
    }
    if (!selectedIdSet.has(items[i].id)) {
      nextItems.push(items[i])
    }
  }

  return { items: nextItems, mergedItemId }
}

export function splitReunitedItem(
  items: readonly ReviewDraftItem[],
  mergedItemId: string
): ReviewDraftItem[] {
  const nextItems: ReviewDraftItem[] = []
  for (const item of items) {
    if (
      item.id === mergedItemId &&
      item.mergedFrom &&
      item.mergedFrom.length > 0
    ) {
      nextItems.push(...item.mergedFrom)
    } else {
      nextItems.push(item)
    }
  }
  return nextItems
}

export function buildImportCommitPlan(
  items: readonly ReviewDraftItem[],
  conflicts: readonly ImportConflict[],
  decisions: ImportDecisions
): ImportCommitPlan {
  if (countUnresolvedConflicts(conflicts, decisions) > 0) {
    throw new Error("UNRESOLVED_CONFLICTS")
  }

  const droppedIds = new Set<string>()
  const catalogConflictsByItemId = new Map<
    string,
    Extract<ImportConflict, { kind: "catalog" }>
  >()

  for (const conflict of conflicts) {
    if (conflict.kind === "intra_scan") {
      const decision = decisions[conflict.key]
      if (decision === "keep_first") {
        droppedIds.add(conflict.secondItemId)
      } else if (decision === "replace_with_second") {
        droppedIds.add(conflict.firstItemId)
      }
    } else {
      catalogConflictsByItemId.set(conflict.itemId, conflict)
    }
  }

  const toCreate: ImportCommitPlan["toCreate"] = []
  const toUpdate: ImportCommitPlan["toUpdate"] = []
  let skippedCount = 0

  for (const item of items) {
    const trimmedTitle = item.title.trim()
    if (!item.included || trimmedTitle.length === 0 || droppedIds.has(item.id)) {
      skippedCount += 1
      continue
    }

    const ingredientNames = item.ingredients.map((ing) => ({
      name: ing.name,
      quantity: ing.quantity ?? null,
    }))

    const originField = item.origin ? { origin: item.origin } : {}
    const bigMealField = item.isBigMeal ? { isBigMeal: true } : {}
    const catalogConflict = catalogConflictsByItemId.get(item.id)
    if (catalogConflict) {
      const decision = decisions[catalogConflict.key]
      if (decision === "keep_existing") {
        skippedCount += 1
      } else if (decision === "replace_existing") {
        toUpdate.push({
          id: catalogConflict.existingMeal.id,
          name: catalogConflict.existingMeal.name,
          ingredientNames,
          ...bigMealField,
        })
      } else {
        toCreate.push({
          name: trimmedTitle,
          ingredientNames,
          ...originField,
          ...bigMealField,
        })
      }
    } else {
      toCreate.push({
        name: trimmedTitle,
        ingredientNames,
        ...originField,
        ...bigMealField,
      })
    }
  }

  return { toCreate, toUpdate, skippedCount }
}
