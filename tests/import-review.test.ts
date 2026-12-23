import { describe, expect, it } from "bun:test"
import {
  buildImportCommitPlan,
  clearDecisionsForItemIds,
  countUnresolvedConflicts,
  createReviewDraftItems,
  detectImportConflicts,
  getEffectiveReviewStep,
  pruneDecisionsForItems,
  reuniteReviewItems,
  splitReunitedItem,
  type ImportDecisions,
} from "@/lib/domain/import-review"
import type { MealWithIngredients } from "@/lib/domain/meals"

const existingCatalog: MealWithIngredients[] = [
  {
    id: "cat-1",
    name: "Pâtes bolognaise",
    origin: "user",
    ingredients: [{ id: "i-1", name: "Pâtes", quantity: "400g" }],
  },
  {
    id: "cat-2",
    name: "Quiche lorraine",
    origin: "user",
    ingredients: [{ id: "i-2", name: "Lardons", quantity: "200g" }],
  },
]

describe("Import Review State Machine", () => {
  it("crée des éléments brouillon avec ids stables et recipeSource dérivé", () => {
    const items = createReviewDraftItems([
      {
        title: "Lasagnes",
        detailedIngredients: [{ name: "Pâtes", quantity: "250g" }],
      },
      {
        title: "Salade verte",
        detailedIngredients: [{ name: "Salade" }],
        isDefaultRecipe: true,
      },
      {
        title: "Tarte aux pommes",
        detailedIngredients: [{ name: "Pommes" }],
        recipeSource: "extracted",
        sourceGroupId: "grp-1",
        sourceGroupLabel: "Menu dimanche",
        occurrences: 2,
      },
      {
        title: "Plat sans ingrédients",
        detailedIngredients: [],
      },
    ])

    expect(items.map((i) => i.id)).toEqual(["draft-0", "draft-1", "draft-2", "draft-3"])
    expect(items.map((i) => i.recipeSource)).toEqual(["ai", "default", "extracted", "none"])
    expect(items.every((i) => i.included)).toBe(true)
    expect(items[0].occurrences).toBe(1)
    expect(items[2].occurrences).toBe(2)
    expect(items[2].sourceGroupId).toBe("grp-1")
    expect(items[2].sourceGroupLabel).toBe("Menu dimanche")
  })

  it("bloque buildImportCommitPlan tant que des conflits ne sont pas résolus", () => {
    const items = createReviewDraftItems([
      { title: "Patte bolo", detailedIngredients: [{ name: "Boeuf haché" }] },
      { title: "Couscous royal", detailedIngredients: [{ name: "Semoule" }] },
    ])

    const decisions: ImportDecisions = {}
    const conflicts = detectImportConflicts(items, existingCatalog, decisions)
    expect(conflicts.length).toBe(1)
    expect(conflicts[0].kind).toBe("catalog")
    expect(countUnresolvedConflicts(conflicts, decisions)).toBe(1)
    expect(() => buildImportCommitPlan(items, conflicts, decisions)).toThrow(
      "UNRESOLVED_CONFLICTS"
    )
  })

  it("gère les interactions intra-scan et catalogue sans conflit catalogue redondant avant résolution", () => {
    const items = createReviewDraftItems([
      { title: "Patte bolo", detailedIngredients: [{ name: "Tomates" }] },
      { title: "Pâtes bolognaise", detailedIngredients: [{ name: "Boeuf", quantity: "500g" }] },
    ])

    // Avant résolution : 1 intra_scan + 1 catalog (uniquement pour draft-0, pas draft-1)
    const initialConflicts = detectImportConflicts(items, existingCatalog, {})
    expect(initialConflicts.map((c) => c.key)).toEqual([
      "intra:draft-0:draft-1",
      "catalog:draft-0:cat-1",
    ])

    // Si on choisit replace_with_second : draft-0 est écarté, draft-1 prend sa place face au catalogue
    const replaceDecisions: ImportDecisions = {
      "intra:draft-0:draft-1": "replace_with_second",
    }
    const afterReplace = detectImportConflicts(items, existingCatalog, replaceDecisions)
    expect(afterReplace.map((c) => c.key)).toEqual([
      "intra:draft-0:draft-1",
      "catalog:draft-1:cat-1",
    ])

    // Si on résout ensuite le catalogue avec replace_existing
    const fullDecisions: ImportDecisions = {
      "intra:draft-0:draft-1": "replace_with_second",
      "catalog:draft-1:cat-1": "replace_existing",
    }
    expect(countUnresolvedConflicts(afterReplace, fullDecisions)).toBe(0)
    const plan = buildImportCommitPlan(items, afterReplace, fullDecisions)
    expect(plan.toCreate).toEqual([])
    expect(plan.toUpdate).toEqual([
      {
        id: "cat-1",
        name: "Pâtes bolognaise",
        ingredientNames: [{ name: "Boeuf", quantity: "500g" }],
      },
    ])
    expect(plan.skippedCount).toBe(1)

    // Si on choisit keep_both sur intra_scan : les deux entrent en conflit avec le catalogue
    const keepBothDecisions: ImportDecisions = {
      "intra:draft-0:draft-1": "keep_both",
    }
    const afterKeepBoth = detectImportConflicts(items, existingCatalog, keepBothDecisions)
    expect(afterKeepBoth.map((c) => c.key)).toEqual([
      "intra:draft-0:draft-1",
      "catalog:draft-0:cat-1",
      "catalog:draft-1:cat-1",
    ])
  })

  it("gère un cluster de 3 variantes intra-scan", () => {
    const items = createReviewDraftItems([
      { title: "Steak", detailedIngredients: [{ name: "Boeuf" }] },
      { title: "Steack", detailedIngredients: [{ name: "Boeuf", quantity: "200g" }] },
      { title: "Steaks", detailedIngredients: [{ name: "Boeuf", quantity: "300g" }] },
    ])

    const decisions: ImportDecisions = {
      "intra:draft-0:draft-1": "keep_first",
      "intra:draft-0:draft-2": "replace_with_second",
    }
    const conflicts = detectImportConflicts(items, [], decisions)
    expect(conflicts.map((c) => c.key)).toEqual([
      "intra:draft-0:draft-1",
      "intra:draft-0:draft-2",
    ])
    expect(countUnresolvedConflicts(conflicts, decisions)).toBe(0)

    const plan = buildImportCommitPlan(items, conflicts, decisions)
    expect(plan.toCreate).toEqual([
      { name: "Steaks", ingredientNames: [{ name: "Boeuf", quantity: "300g" }] },
    ])
    expect(plan.toUpdate).toEqual([])
    expect(plan.skippedCount).toBe(2)
  })

  it("applique keep_existing, replace_existing, keep_both et les éléments décochés dans le plan", () => {
    const items = createReviewDraftItems([
      { title: "Pâtes bolognaise", detailedIngredients: [{ name: "Pâtes" }] },
      { title: "Quiche lorraine", detailedIngredients: [{ name: "Oeufs", quantity: "4" }] },
      { title: "Couscous", detailedIngredients: [{ name: "Semoule" }] },
      { title: "Ignoré", detailedIngredients: [{ name: "Rien" }] },
    ])
    items[3].included = false

    const decisions: ImportDecisions = {
      "catalog:draft-0:cat-1": "keep_existing",
      "catalog:draft-1:cat-2": "keep_both",
    }
    const conflicts = detectImportConflicts(items, existingCatalog, decisions)
    const plan = buildImportCommitPlan(items, conflicts, decisions)
    expect(plan.toCreate.map((c) => c.name)).toEqual(["Quiche lorraine", "Couscous"])
    expect(plan.toUpdate).toEqual([])
    expect(plan.skippedCount).toBe(2)
  })

  it("réunit des éléments, déduplique les ingrédients, annule en 1 clic et recalcule les conflits", () => {
    const items = createReviewDraftItems([
      {
        title: "Steak",
        detailedIngredients: [
          { name: "Boeuf", quantity: "200g" },
          { name: "Beurre" },
        ],
        sourceGroupId: "line-1",
        sourceGroupLabel: "Steak frites",
      },
      {
        title: "Frites",
        detailedIngredients: [
          { name: "Pommes de terre", quantity: "400g" },
          { name: "Beurre", quantity: "20g" },
        ],
        sourceGroupId: "line-1",
        sourceGroupLabel: "Steak frites",
      },
      {
        title: "Quiche lorraine",
        detailedIngredients: [{ name: "Lardons" }],
      },
    ])

    // Réunir les 2 éléments du même groupe utilise sourceGroupLabel
    const { items: reunited, mergedItemId } = reuniteReviewItems(items, [
      "draft-0",
      "draft-1",
    ])
    expect(reunited.length).toBe(2)
    expect(reunited[0].id).toBe(mergedItemId)
    expect(reunited[0].title).toBe("Steak frites")
    expect(reunited[0].ingredients).toEqual([
      { name: "Boeuf", quantity: "200g" },
      { name: "Beurre", quantity: "20g" },
      { name: "Pommes de terre", quantity: "400g" },
    ])
    expect(reunited[0].mergedFrom?.length).toBe(2)

    // Détection réactive : si le catalogue contient "Steak frites", le conflit apparaît
    const catalogWithCombined: MealWithIngredients[] = [
      { id: "cat-99", name: "Steak frites", origin: "user", ingredients: [] },
    ]
    const conflictsBeforeSplit = detectImportConflicts(reunited, catalogWithCombined, {})
    expect(conflictsBeforeSplit.some((c) => c.kind === "catalog" && c.itemId === mergedItemId)).toBe(true)

    // Annulation 1 clic (split) restaure exactement les items d'origine et supprime le conflit
    const restored = splitReunitedItem(reunited, mergedItemId)
    expect(restored.length).toBe(3)
    expect(restored[0].id).toBe("draft-0")
    expect(restored[1].id).toBe("draft-1")
    expect(restored[2].id).toBe("draft-2")
    const conflictsAfterSplit = detectImportConflicts(restored, catalogWithCombined, {})
    expect(conflictsAfterSplit.length).toBe(0)
  })

  it("rejette reuniteReviewItems avec moins de 2 ids valides et tronque les titres longs à 80 chars", () => {
    const items = createReviewDraftItems([
      { title: "A".repeat(50), detailedIngredients: [] },
      { title: "B".repeat(50), detailedIngredients: [] },
    ])

    expect(() => reuniteReviewItems(items, ["draft-0"])).toThrow()

    const { items: joined } = reuniteReviewItems(items, ["draft-0", "draft-1"])
    expect(joined[0].title.length <= 80).toBe(true)
    expect(joined[0].title.includes(" / ")).toBe(true)

    const { items: custom } = reuniteReviewItems(items, ["draft-0", "draft-1"], "  Mon plat  ")
    expect(custom[0].title).toBe("Mon plat")
  })

  it("calcule l'étape effective selon le nombre de conflits", () => {
    expect(getEffectiveReviewStep("reunite_and_edit", 0)).toBe("reunite_and_edit")
    expect(getEffectiveReviewStep("resolve_conflicts", 0)).toBe("reunite_and_edit")
    expect(getEffectiveReviewStep("resolve_conflicts", -1)).toBe("reunite_and_edit")
    expect(getEffectiveReviewStep("reunite_and_edit", 2)).toBe("reunite_and_edit")
    expect(getEffectiveReviewStep("resolve_conflicts", 2)).toBe("resolve_conflicts")
  })

  it("élague les décisions obsolètes avec pruneDecisionsForItems et supprime celles ciblées avec clearDecisionsForItemIds", () => {
    const items = createReviewDraftItems([
      { title: "Plat A", detailedIngredients: [] },
      { title: "Plat B", detailedIngredients: [] },
      { title: "Plat C", detailedIngredients: [] },
    ])

    const decisions: ImportDecisions = {
      "intra:draft-0:draft-1": "keep_first",
      "intra:draft-0:draft-missing": "keep_both",
      "catalog:draft-1:cat-1": "replace_existing",
      "catalog:draft-2:cat-2": "keep_existing",
      "catalog:draft-gone:cat-1": "keep_both",
    }

    expect(pruneDecisionsForItems(items, decisions)).toEqual({
      "intra:draft-0:draft-1": "keep_first",
      "catalog:draft-1:cat-1": "replace_existing",
      "catalog:draft-2:cat-2": "keep_existing",
    })

    expect(clearDecisionsForItemIds(["draft-1"], decisions)).toEqual({
      "intra:draft-0:draft-missing": "keep_both",
      "catalog:draft-2:cat-2": "keep_existing",
      "catalog:draft-gone:cat-1": "keep_both",
    })

    expect(clearDecisionsForItemIds(["draft-0", "draft-2"], decisions)).toEqual({
      "catalog:draft-1:cat-1": "replace_existing",
      "catalog:draft-gone:cat-1": "keep_both",
    })
  })

  it("propage origin dans createReviewDraftItems, reuniteReviewItems et buildImportCommitPlan", () => {
    const items = createReviewDraftItems([
      {
        title: "Pâtes bolognaise",
        detailedIngredients: [{ name: "Pâtes" }],
        origin: "user",
      },
      {
        title: "Soupe",
        detailedIngredients: [{ name: "Carottes" }],
        origin: "ai",
      },
      {
        title: "Croûtons",
        detailedIngredients: [{ name: "Pain" }],
        origin: "ai",
      },
      {
        title: "Salade",
        detailedIngredients: [{ name: "Laitue" }],
        origin: "user",
      },
      {
        title: "Tarte sans origin",
        detailedIngredients: [{ name: "Pommes" }],
      },
    ])

    expect(items[0].origin).toBe("user")
    expect(items[1].origin).toBe("ai")
    expect("origin" in items[4]).toBe(false)

    // Fusionner deux items "ai" conserve origin: "ai"
    const { items: afterAiMerge } = reuniteReviewItems(items, ["draft-1", "draft-2"])
    const aiMerged = afterAiMerge.find((i) => i.title === "Soupe / Croûtons")
    expect(aiMerged?.origin).toBe("ai")

    // Fusionner un item "ai" avec un item "user" privilégie "user"
    const { items: afterMixedMerge } = reuniteReviewItems(afterAiMerge, [
      aiMerged!.id,
      "draft-3",
    ])
    const mixedMerged = afterMixedMerge.find((i) => i.title.includes("Salade"))
    expect(mixedMerged?.origin).toBe("user")

    // Fusionner deux items sans origin omet la propriété origin
    const noOriginItems = createReviewDraftItems([
      { title: "A", detailedIngredients: [] },
      { title: "B", detailedIngredients: [] },
    ])
    const { items: noOriginMerged } = reuniteReviewItems(noOriginItems, [
      "draft-0",
      "draft-1",
    ])
    expect("origin" in noOriginMerged[0]).toBe(false)

    // buildImportCommitPlan propage origin uniquement lorsqu'il est défini (y compris sur keep_both)
    const decisions: ImportDecisions = {
      "catalog:draft-0:cat-1": "keep_both",
    }
    const conflicts = detectImportConflicts(afterMixedMerge, existingCatalog, decisions)
    const plan = buildImportCommitPlan(afterMixedMerge, conflicts, decisions)
    expect(plan.toCreate).toEqual([
      {
        name: "Pâtes bolognaise",
        ingredientNames: [{ name: "Pâtes", quantity: null }],
        origin: "user",
      },
      {
        name: "Soupe / Croûtons / Salade",
        ingredientNames: [
          { name: "Carottes", quantity: null },
          { name: "Pain", quantity: null },
          { name: "Laitue", quantity: null },
        ],
        origin: "user",
      },
      {
        name: "Tarte sans origin",
        ingredientNames: [{ name: "Pommes", quantity: null }],
      },
    ])
    expect("origin" in plan.toCreate[2]).toBe(false)
  })
})
