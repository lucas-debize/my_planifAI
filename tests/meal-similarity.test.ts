import { describe, it, expect } from "bun:test"
import {
  areMealNamesSimilar,
  catalogDuplicatePairKey,
  computeMealSimilarityScore,
  findBestSimilarMeal,
  findCatalogDuplicatePairs,
  findSimilarMeal,
  isExactMealNameMatch,
  levenshteinDistance,
} from "@/lib/domain/meal-similarity"
import type { MealWithIngredients } from "@/lib/domain/meals"

describe("Détection et comparaison de similarité de plats (Meal Similarity & Merge)", () => {
  describe("levenshteinDistance", () => {
    it("calcule la distance d'édition exacte", () => {
      expect(levenshteinDistance("lasagne", "lasagne")).toBe(0)
      expect(levenshteinDistance("lasagne", "lasagnes")).toBe(1)
      expect(levenshteinDistance("poulet", "porc")).toBe(4)
    })
  })

  describe("isExactMealNameMatch", () => {
    it("reconnaît uniquement les titres strictement identiques modulo casse et espaces", () => {
      expect(isExactMealNameMatch("Quiche Lorraine", "  quiche   lorraine ")).toBe(true)
      expect(isExactMealNameMatch("Steak", "steak")).toBe(true)
    })

    it("renvoie false pour les fautes de frappe et pluriels", () => {
      expect(isExactMealNameMatch("Steack", "Steak")).toBe(false)
      expect(isExactMealNameMatch("Haricot vert", "Haricots verts")).toBe(false)
      expect(isExactMealNameMatch("", "")).toBe(false)
    })
  })

  describe("areMealNamesSimilar & computeMealSimilarityScore", () => {
    it("détecte des noms identiques malgré la casse ou la ponctuation", () => {
      expect(areMealNamesSimilar("Quiche Lorraine", "quiche lorraine")).toBe(true)
      expect(areMealNamesSimilar("Poulet rôti !", "poulet roti")).toBe(true)
      expect(computeMealSimilarityScore("Quiche Lorraine", "quiche lorraine")).toBe(1)
    })

    it("détecte des variantes proches avec ou sans articles", () => {
      expect(areMealNamesSimilar("Quiche aux poireaux", "Quiche poireaux")).toBe(true)
      expect(areMealNamesSimilar("Gratin de pâtes", "Gratin pâtes")).toBe(true)
      expect(areMealNamesSimilar("Tarte aux pommes maison", "Tarte aux pommes")).toBe(true)
    })

    it("détecte des fautes de frappe légères, pluriels et abréviations manuscrites", () => {
      expect(areMealNamesSimilar("Salade césar", "Salade cesar")).toBe(true)
      expect(areMealNamesSimilar("Tartiflette savoyarde", "Tartiflette savoyard")).toBe(true)
      expect(areMealNamesSimilar("Steack", "Steak")).toBe(true)
      expect(areMealNamesSimilar("Patte bolo", "Pâtes bolognaise")).toBe(true)
      expect(areMealNamesSimilar("Haricot vert", "Haricots verts")).toBe(true)
      expect(areMealNamesSimilar("Sand. Thon", "Sandwich au thon")).toBe(true)
      expect(areMealNamesSimilar("Pâtes carbo", "Pâtes carbonara")).toBe(true)
      expect(areMealNamesSimilar("Purée pdt", "Purée de pommes de terre")).toBe(true)
      expect(areMealNamesSimilar("Gratin patates", "Gratin de pommes de terre")).toBe(true)
    })

    it("détecte les inversions d'ordre de mots avec un score de 0.95", () => {
      expect(computeMealSimilarityScore("Bourguignon porc", "Porc bourguignon")).toBe(0.95)
      expect(areMealNamesSimilar("Bourguignon porc", "Porc bourguignon")).toBe(true)
    })

    it("autorise l'inclusion bornée mais bloque les faux positifs trop courts", () => {
      expect(computeMealSimilarityScore("Salade", "Salade verte")).toBe(0.85)
      expect(areMealNamesSimilar("Salade", "Salade verte")).toBe(true)
      expect(areMealNamesSimilar("Poulet", "Poulet basquaise")).toBe(false)
      expect(areMealNamesSimilar("Salade", "Salade de chèvre chaud")).toBe(false)
    })

    it("ne confond pas des plats distincts", () => {
      expect(areMealNamesSimilar("Poulet rôti", "Boeuf bourguignon")).toBe(false)
      expect(areMealNamesSimilar("Pizza 4 fromages", "Pizza reine")).toBe(false)
      expect(areMealNamesSimilar("Pâtes carbonara", "Pâtes bolognaise")).toBe(false)
      expect(computeMealSimilarityScore("", "Pizza")).toBe(0)
    })
  })

  describe("findSimilarMeal & findBestSimilarMeal", () => {
    const existing: MealWithIngredients[] = [
      {
        id: "m-1",
        name: "Quiche aux poireaux",
        origin: "user",
        ingredients: [{ id: "i-1", name: "Poireaux" }],
      },
      {
        id: "m-2",
        name: "Poulet basquaise",
        origin: "user",
        ingredients: [{ id: "i-2", name: "Poulet" }],
      },
    ]

    it("trouve le plat existant correspondant", () => {
      const match = findSimilarMeal("Quiche poireaux", existing)
      expect(match).not.toBeNull()
      expect(match?.id).toBe("m-1")
    })

    it("choisit le meilleur score et départage les égalités en faveur du premier", () => {
      const candidates: MealWithIngredients[] = [
        { id: "a", name: "Salade verte", origin: "user", ingredients: [] },
        { id: "b", name: "Salade", origin: "user", ingredients: [] },
      ]
      expect(findBestSimilarMeal("Salade", candidates)?.id).toBe("b")

      const tieCandidates: MealWithIngredients[] = [
        { id: "first", name: "Quiche poireaux", origin: "user", ingredients: [] },
        { id: "second", name: "Quiche aux poireaux", origin: "user", ingredients: [] },
      ]
      expect(findBestSimilarMeal("Quiche aux poireaux", tieCandidates)?.id).toBe("first")
    })

    it("ignore l'id exclu en cas d'édition", () => {
      const match = findSimilarMeal("Quiche aux poireaux", existing, "m-1")
      expect(match).toBeNull()
    })

    it("renvoie null si aucun plat ne correspond", () => {
      const match = findSimilarMeal("Couscous royal", existing)
      expect(match).toBeNull()
    })
  })

  describe("findCatalogDuplicatePairs", () => {
    const catalog: MealWithIngredients[] = [
      { id: "m-1", name: "Pâtes bolognaise", origin: "user", ingredients: [] },
      { id: "m-2", name: "Patte bolo", origin: "user", ingredients: [] },
      { id: "m-3", name: "Haricot vert", origin: "user", ingredients: [] },
      { id: "m-4", name: "Haricots verts", origin: "user", ingredients: [] },
      { id: "m-5", name: "Couscous royal", origin: "user", ingredients: [] },
    ]

    it("génère une clé canonique indépendante de l'ordre des ids", () => {
      expect(catalogDuplicatePairKey("m-2", "m-1")).toBe("m-1::m-2")
      expect(catalogDuplicatePairKey("m-1", "m-2")).toBe("m-1::m-2")
    })

    it("détecte les paires uniques triées par score décroissant et respecte dismissedPairKeys", () => {
      const pairs = findCatalogDuplicatePairs(catalog)
      expect(pairs.length).toBe(2)
      expect(pairs[0].key).toBe("m-3::m-4")
      expect(pairs[0].score).toBe(1)
      expect(pairs[1].key).toBe("m-1::m-2")
      expect(pairs[1].score).toBeGreaterThanOrEqual(0.75)

      const filtered = findCatalogDuplicatePairs(catalog, new Set(["m-3::m-4"]))
      expect(filtered.length).toBe(1)
      expect(filtered[0].key).toBe("m-1::m-2")
    })
  })
})
