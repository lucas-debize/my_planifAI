import { normalizeName } from "@/lib/ingredients"
import type { MealWithIngredients } from "@/lib/domain/meals"

/**
 * Calcule la distance d'édition de Levenshtein entre deux chaînes.
 */
export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length

  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let prev = i
    for (let j = 1; j <= b.length; j++) {
      const val = a[i - 1] === b[j - 1] ? row[j - 1] : Math.min(row[j - 1], prev, row[j]) + 1
      row[j - 1] = prev
      prev = val
    }
    row[b.length] = prev
  }
  return row[b.length]
}

const STOP_WORDS = new Set([
  "la",
  "le",
  "les",
  "un",
  "une",
  "des",
  "du",
  "de",
  "d",
  "au",
  "aux",
  "a",
  "et",
  "maison",
  "facon",
])

const SHORTHAND_EXPANSIONS: Readonly<Record<string, readonly string[]>> = {
  bolo: ["bolognaise"],
  carbo: ["carbonara"],
  sand: ["sandwich"],
  pdt: ["pomme", "terre"],
  pdts: ["pomme", "terre"],
  patate: ["pomme", "terre"],
  patates: ["pomme", "terre"],
}

function singularizeFrenchToken(token: string): string {
  if (token.length >= 4 && (token.endsWith("s") || token.endsWith("x"))) {
    return token.slice(0, -1)
  }
  return token
}

/**
 * Nettoie une chaîne pour comparaison lexicale souple
 * (sans accents, sans ponctuation, sans mots de liaison, avec abréviations courantes et singularisation légère).
 */
function simplifyForComparison(s: string): string {
  const cleaned = normalizeName(s)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()

  if (!cleaned) return ""

  const tokens: string[] = []
  for (const rawToken of cleaned.split(" ")) {
    if (!rawToken || STOP_WORDS.has(rawToken)) continue
    const expanded = SHORTHAND_EXPANSIONS[rawToken]
    if (expanded) {
      for (const exp of expanded) {
        tokens.push(singularizeFrenchToken(exp))
      }
    } else {
      tokens.push(singularizeFrenchToken(rawToken))
    }
  }
  return tokens.join(" ")
}

function relativeLevenshtein(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length)
  if (maxLen === 0) return 0
  return 1 - levenshteinDistance(a, b) / maxLen
}

/**
 * Vérifie une correspondance exacte modulo casse, espaces et trim.
 * Les fautes de frappe ou variations singulier/pluriel renvoient false.
 */
export function isExactMealNameMatch(nameA: string, nameB: string): boolean {
  const normA = normalizeName(nameA)
  const normB = normalizeName(nameB)
  return normA.length > 0 && normA === normB
}

/**
 * Calcule un score de similarité entre 0 et 1 pour deux noms de plats.
 */
export function computeMealSimilarityScore(nameA: string, nameB: string): number {
  const normA = simplifyForComparison(nameA)
  const normB = simplifyForComparison(nameB)
  if (!normA || !normB) return 0
  if (normA === normB) return 1

  const sortedA = normA.split(" ").sort().join(" ")
  const sortedB = normB.split(" ").sort().join(" ")
  if (sortedA === sortedB) return 0.95

  const minLen = Math.min(normA.length, normB.length)
  const maxLen = Math.max(normA.length, normB.length)
  if (minLen >= 6 && minLen / maxLen >= 0.5 && (normA.includes(normB) || normB.includes(normA))) {
    return 0.85
  }

  return Math.max(relativeLevenshtein(normA, normB), relativeLevenshtein(sortedA, sortedB))
}

const SIMILARITY_THRESHOLD = 0.75

/**
 * Détermine si deux titres de plats sont identiques ou fortement similaires.
 */
export function areMealNamesSimilar(nameA: string, nameB: string): boolean {
  return computeMealSimilarityScore(nameA, nameB) >= SIMILARITY_THRESHOLD
}

/**
 * Trouve le plat existant au meilleur score de similarité (>= 0.75).
 * En cas d'égalité de score, conserve le premier élément rencontré.
 */
export function findBestSimilarMeal(
  candidateName: string,
  existingMeals: readonly MealWithIngredients[],
  excludeMealId?: string
): MealWithIngredients | null {
  let bestMeal: MealWithIngredients | null = null
  let bestScore = -1

  for (const existing of existingMeals) {
    if (excludeMealId && existing.id === excludeMealId) continue
    const score = computeMealSimilarityScore(candidateName, existing.name)
    if (score >= SIMILARITY_THRESHOLD && score > bestScore) {
      bestScore = score
      bestMeal = existing
    }
  }

  return bestMeal
}

/**
 * Trouve un plat similaire dans une liste de plats existants.
 */
export function findSimilarMeal(
  candidateName: string,
  existingMeals: MealWithIngredients[],
  excludeMealId?: string
): MealWithIngredients | null {
  return findBestSimilarMeal(candidateName, existingMeals, excludeMealId)
}

export function catalogDuplicatePairKey(idA: string, idB: string): string {
  return idA < idB ? `${idA}::${idB}` : `${idB}::${idA}`
}

export type CatalogDuplicatePair = {
  key: string
  first: MealWithIngredients
  second: MealWithIngredients
  score: number
}

/**
 * Détecte les paires uniques de plats potentiellement en doublon dans un catalogue.
 */
export function findCatalogDuplicatePairs(
  meals: readonly MealWithIngredients[],
  dismissedPairKeys?: ReadonlySet<string>
): CatalogDuplicatePair[] {
  const pairs: CatalogDuplicatePair[] = []

  for (let i = 0; i < meals.length; i++) {
    const first = meals[i]
    for (let j = i + 1; j < meals.length; j++) {
      const second = meals[j]
      const key = catalogDuplicatePairKey(first.id, second.id)
      if (dismissedPairKeys?.has(key)) continue
      const score = computeMealSimilarityScore(first.name, second.name)
      if (score >= SIMILARITY_THRESHOLD) {
        pairs.push({ key, first, second, score })
      }
    }
  }

  return pairs.sort((a, b) => b.score - a.score)
}
