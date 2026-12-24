import { describe, expect, it } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { extractMealsFromText } from "@/lib/ai/recipe-extractor"
import {
  buildImportCommitPlan,
  createReviewDraftItems,
  detectImportConflicts,
  reuniteReviewItems,
  type ImportDecisions,
} from "@/lib/domain/import-review"
import {
  buildExportFilename,
  buildMealsExportPayload,
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_INGREDIENTS_PER_MEAL,
  MAX_IMPORT_MEALS,
  MEALS_EXPORT_FORMAT,
  MEALS_EXPORT_VERSION,
  parseMealsImportJson,
  serializeMealsToJson,
  serializeMealsToText,
} from "@/lib/domain/meals-export"
import type { MealWithIngredients } from "@/lib/domain/meals"

const sampleMeals: MealWithIngredients[] = [
  {
    id: "meal-z",
    name: "Zeste de citron rôti",
    origin: "ai",
    familyId: "fam-123",
    createdByUserId: "user-1",
    createdByName: "Alice",
    ingredients: [
      { id: "ing-1", name: "Citron", quantity: "2" },
      { id: "ing-2", name: "Huile d'olive", quantity: null },
    ],
  },
  {
    id: "meal-e",
    name: "Épinards à la crème",
    origin: "user",
    familyId: "fam-123",
    createdByUserId: "user-2",
    createdByName: "Bob",
    ingredients: [
      { id: "ing-3", name: "Épinards", quantity: "500g" },
      { id: "ing-4", name: "Crème fraîche", quantity: "20 cl" },
    ],
  },
  {
    id: "meal-c",
    name: "Couscous maison",
    origin: "user",
    familyId: null,
    createdByUserId: null,
    createdByName: null,
    ingredients: [],
  },
]

const fixedDate = new Date(2026, 3, 15, 14, 30, 0)

describe("Export / Import des idées de repas", () => {
  it("expose les constantes attendues", () => {
    expect(MEALS_EXPORT_FORMAT).toBe("planifia-ideas")
    expect(MEALS_EXPORT_VERSION).toBe(1)
    expect(MAX_IMPORT_FILE_BYTES).toBe(2 * 1024 * 1024)
    expect(MAX_IMPORT_MEALS).toBe(500)
    expect(MAX_IMPORT_INGREDIENTS_PER_MEAL).toBe(60)
  })

  it("construit et sérialise un JSON trié FR sans aucun ID interne et en préservant quantités et origin", () => {
    const payload = buildMealsExportPayload(sampleMeals, {
      scope: "family",
      scopeName: "Famille Martin",
      exportedAt: fixedDate,
    })

    expect(payload.format).toBe("planifia-ideas")
    expect(payload.version).toBe(1)
    expect(payload.exportedAt).toBe(fixedDate.toISOString())
    expect(payload.scope).toBe("family")
    expect(payload.scopeName).toBe("Famille Martin")
    expect(payload.mealsCount).toBe(3)
    expect(payload.meals.map((m) => m.name)).toEqual([
      "Couscous maison",
      "Épinards à la crème",
      "Zeste de citron rôti",
    ])
    expect(payload.meals.map((m) => m.origin)).toEqual(["user", "user", "ai"])
    expect(payload.meals[2].ingredients).toEqual([
      { name: "Citron", quantity: "2" },
      { name: "Huile d'olive", quantity: null },
    ])

    const json = serializeMealsToJson(sampleMeals, {
      scope: "personal",
      exportedAt: fixedDate,
    })
    expect(json).not.toContain("meal-z")
    expect(json).not.toContain("meal-e")
    expect(json).not.toContain("fam-123")
    expect(json).not.toContain("user-1")
    expect(json).not.toContain("Alice")
    expect(json).not.toContain("ing-1")

    const parsedRaw = JSON.parse(json) as Record<string, unknown>
    expect("scopeName" in parsedRaw).toBe(false)
    expect(parsedRaw.mealsCount).toBe(3)
  })

  it("génère un export TXT lisible pour personnel, famille nommée et famille sans nom", () => {
    const personalTxt = serializeMealsToText(sampleMeals, {
      scope: "personal",
      exportedAt: fixedDate,
    })
    expect(personalTxt).toBe(
      [
        "# Mes idées de repas — PlanifIA (3 plats)",
        "Exporté le 15/04/2026",
        "",
        "=== PLAT : Couscous maison ===",
        "(Aucun ingrédient renseigné)",
        "",
        "=== PLAT : Épinards à la crème ===",
        "Ingrédients :",
        "- 500g Épinards",
        "- 20 cl Crème fraîche",
        "",
        "=== PLAT : Zeste de citron rôti ===",
        "Ingrédients :",
        "- 2 Citron",
        "- Huile d'olive",
      ].join("\n")
    )

    const singleFamilyNamed = serializeMealsToText([sampleMeals[1]], {
      scope: "family",
      scopeName: "Chez nous",
      exportedAt: fixedDate,
    })
    expect(singleFamilyNamed.startsWith("# Idées de repas (Chez nous) — PlanifIA (1 plat)\nExporté le 15/04/2026")).toBe(true)

    const familyUnnamed = serializeMealsToText([sampleMeals[1]], {
      scope: "family",
      exportedAt: fixedDate,
    })
    expect(familyUnnamed.startsWith("# Idées de repas du groupe — PlanifIA (1 plat)\nExporté le 15/04/2026")).toBe(true)
  })

  it("assure un aller-retour TXT compatible avec extractMealsFromText", () => {
    const meals: MealWithIngredients[] = [
      {
        id: "m-1",
        name: "Pâtes bolognaise",
        origin: "user",
        ingredients: [
          { id: "i-1", name: "Pâtes", quantity: "400 g" },
          { id: "i-2", name: "Boeuf haché", quantity: "350 g" },
          { id: "i-3", name: "Sauce tomate", quantity: null },
        ],
      },
      {
        id: "m-2",
        name: "Ratatouille provençale",
        origin: "ai",
        ingredients: [
          { id: "i-4", name: "Courgettes", quantity: "2" },
          { id: "i-5", name: "Aubergine", quantity: "1" },
        ],
      },
    ]

    const txt = serializeMealsToText(meals, {
      scope: "personal",
      exportedAt: fixedDate,
    })
    const extracted = extractMealsFromText(txt, "text", "list")

    expect(extracted.kind).toBe("list")
    expect(extracted.meals.map((m) => m.title)).toEqual([
      "Pâtes bolognaise",
      "Ratatouille provençale",
    ])
    expect(extracted.meals[0].detailedIngredients.length).toBe(3)
    expect(extracted.meals[1].detailedIngredients.length).toBe(2)
  })

  it("génère des noms de fichiers conformes pour perso et famille", () => {
    expect(
      buildExportFilename("json", { scope: "personal", date: fixedDate })
    ).toBe("planifia-idees-perso-2026-04-15.json")
    expect(
      buildExportFilename("txt", {
        scope: "family",
        scopeName: "Famille Martin",
        date: fixedDate,
      })
    ).toBe("planifia-idees-famille-2026-04-15.txt")
  })

  it("importe un JSON valide en préservant origin, quantités et plats sans ingrédients", () => {
    const json = serializeMealsToJson(sampleMeals, {
      scope: "personal",
      exportedAt: fixedDate,
    })

    const imported = parseMealsImportJson(json)
    expect(imported).toEqual([
      {
        title: "Couscous maison",
        detailedIngredients: [],
        recipeSource: "none",
        occurrences: 1,
        origin: "user",
      },
      {
        title: "Épinards à la crème",
        detailedIngredients: [
          { name: "Épinards", quantity: "500g" },
          { name: "Crème fraîche", quantity: "20 cl" },
        ],
        recipeSource: "extracted",
        occurrences: 1,
        origin: "user",
      },
      {
        title: "Zeste de citron rôti",
        detailedIngredients: [
          { name: "Citron", quantity: "2" },
          { name: "Huile d'olive" },
        ],
        recipeSource: "extracted",
        occurrences: 1,
        origin: "ai",
      },
    ])
  })

  it("déduplique les ingrédients par normalizeName, accepte les chaînes, tronque et limite à 60 ingrédients", () => {
    const manyIngredients = [
      { name: "  Tomates  ", quantity: "  400g  " },
      { name: "tomates", quantity: "900g" },
      "  Basilic  ",
      { name: "   ", quantity: "10g" },
      { name: "A".repeat(100), quantity: "9".repeat(60) },
      ...Array.from({ length: 70 }, (_, idx) => ({
        name: `Ingrédient ${idx + 1}`,
        quantity: `${idx + 1}g`,
      })),
    ]

    const raw = JSON.stringify({
      format: MEALS_EXPORT_FORMAT,
      version: MEALS_EXPORT_VERSION,
      meals: [
        {
          name: "   Gratin   dauphinois   ",
          ingredients: manyIngredients,
        },
        {
          name: "   ",
          ingredients: ["Sel"],
        },
      ],
    })

    const imported = parseMealsImportJson(raw)
    expect(imported.length).toBe(1)
    expect(imported[0].title).toBe("Gratin dauphinois")
    expect(imported[0].origin).toBe("user")
    expect(imported[0].detailedIngredients.length).toBe(60)
    expect(imported[0].detailedIngredients[0]).toEqual({
      name: "Tomates",
      quantity: "400g",
    })
    expect(imported[0].detailedIngredients[1]).toEqual({
      name: "Basilic",
    })
    expect(imported[0].detailedIngredients[2]).toEqual({
      name: "A".repeat(80),
      quantity: "9".repeat(40),
    })
  })

  it("rejette les fichiers JSON invalides, mauvais format, version > 1, > 500 plats et 0 plat valide", () => {
    expect(() => parseMealsImportJson("")).toThrow(
      "Le fichier sélectionné n'est pas un JSON valide."
    )
    expect(() => parseMealsImportJson("   ")).toThrow(
      "Le fichier sélectionné n'est pas un JSON valide."
    )
    expect(() => parseMealsImportJson("{not json")).toThrow(
      "Le fichier sélectionné n'est pas un JSON valide."
    )

    expect(() => parseMealsImportJson("[]")).toThrow(
      "Ce fichier n'est pas une sauvegarde PlanifIA reconnue."
    )
    expect(() =>
      parseMealsImportJson(JSON.stringify({ format: "autre-app", meals: [] }))
    ).toThrow("Ce fichier n'est pas une sauvegarde PlanifIA reconnue.")
    expect(() =>
      parseMealsImportJson(JSON.stringify({ format: MEALS_EXPORT_FORMAT }))
    ).toThrow("Ce fichier n'est pas une sauvegarde PlanifIA reconnue.")

    expect(() =>
      parseMealsImportJson(
        JSON.stringify({
          format: MEALS_EXPORT_FORMAT,
          version: 2,
          meals: [{ name: "Test", ingredients: [] }],
        })
      )
    ).toThrow(
      "Cette version de sauvegarde n'est pas supportée par cette version de PlanifIA."
    )

    const tooManyMeals = Array.from({ length: MAX_IMPORT_MEALS + 1 }, (_, i) => ({
      name: `Plat ${i}`,
      ingredients: [],
    }))
    expect(() =>
      parseMealsImportJson(
        JSON.stringify({
          format: MEALS_EXPORT_FORMAT,
          version: 1,
          meals: tooManyMeals,
        })
      )
    ).toThrow(
      "La sauvegarde contient trop de recettes (maximum 500 plats par import)."
    )

    expect(() =>
      parseMealsImportJson(
        JSON.stringify({
          format: MEALS_EXPORT_FORMAT,
          version: 1,
          meals: [],
        })
      )
    ).toThrow("Aucune recette valide trouvée dans ce fichier de sauvegarde.")

    expect(() =>
      parseMealsImportJson(
        JSON.stringify({
          format: MEALS_EXPORT_FORMAT,
          version: 1,
          meals: [{ name: "   " }, 42, null],
        })
      )
    ).toThrow("Aucune recette valide trouvée dans ce fichier de sauvegarde.")
  })

  it("crée des doublons distincts avec allowDuplicates et relit les plats dans l'ordre avec listMealsByIds", () => {
    const directory = mkdtempSync(join(tmpdir(), "planifia-export-"))
    const mealsMod = JSON.stringify(new URL("../lib/domain/meals.ts", import.meta.url).href)
    const devClientMod = JSON.stringify(new URL("../lib/dev/client.ts", import.meta.url).href)
    const devStoreMod = JSON.stringify(new URL("../lib/dev/store.ts", import.meta.url).href)

    const script = `
      const { createDevClient } = await import(${devClientMod})
      const { withStore } = await import(${devStoreMod})
      const { createMeals, listMealsByIds } = await import(${mealsMod})
      const client = createDevClient()
      const scope = { type: "personal", userId: "11111111-1111-4111-8111-111111111111" }
      await withStore((store) => {
        store.meals = []
        store.ingredients = []
        store.meal_ingredients = []
      }, true)

      const empty = await listMealsByIds(client, scope, [])
      const refs = await createMeals(
        client,
        scope,
        [
          { name: "Quiche", origin: "user", ingredientNames: [{ name: "Oeufs", quantity: "3" }] },
          { name: "Quiche", origin: "user", ingredientNames: [{ name: "Oeufs", quantity: "3" }] },
          { name: "Salade", origin: "ai", ingredientNames: [{ name: "Laitue" }] },
        ],
        { allowDuplicates: true }
      )
      const reversed = await listMealsByIds(client, scope, [refs[2].id, refs[0].id, refs[1].id])
      console.log(JSON.stringify({
        emptyCount: empty.length,
        distinctIds: new Set(refs.map((r) => r.id)).size,
        reversedNames: reversed.map((m) => [m.id, m.name, m.origin, m.ingredients.map((i) => [i.name, i.quantity])]),
        expectedOrder: [refs[2].id, refs[0].id, refs[1].id],
      }))
    `
    try {
      const child = spawnSync(process.execPath, ["--eval", script], {
        cwd: directory,
        encoding: "utf8",
        timeout: 15000,
      })
      if (child.error) throw child.error
      if (child.status !== 0) {
        throw new Error(child.stderr || "Subprocess failed")
      }
      const res = JSON.parse(child.stdout) as {
        emptyCount: number
        distinctIds: number
        reversedNames: [string, string, string, [string, string | null][]][]
        expectedOrder: string[]
      }
      expect(res.emptyCount).toBe(0)
      expect(res.distinctIds).toBe(3)
      expect(res.reversedNames.map((entry) => entry[0])).toEqual(res.expectedOrder)
      expect(res.reversedNames.map((entry) => [entry[1], entry[2]])).toEqual([
        ["Salade", "ai"],
        ["Quiche", "user"],
        ["Quiche", "user"],
      ])
      expect(res.reversedNames[1][3]).toEqual([["Oeufs", "3"]])
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it("exporte, importe et propage isBigMeal dans la revue d'import uniquement quand true", () => {
    const mealsWithFlag: MealWithIngredients[] = [
      {
        id: "m-big",
        name: "Lasagnes familiales",
        origin: "user",
        isBigMeal: true,
        ingredients: [{ id: "i-1", name: "Boeuf", quantity: "500g" }],
      },
      {
        id: "m-normal",
        name: "Salade niçoise",
        origin: "user",
        isBigMeal: false,
        ingredients: [{ id: "i-2", name: "Thon", quantity: "1 boîte" }],
      },
    ]

    const payload = buildMealsExportPayload(mealsWithFlag, {
      scope: "personal",
      exportedAt: fixedDate,
    })
    expect(payload.meals[0].isBigMeal).toBe(true)
    expect("isBigMeal" in payload.meals[1]).toBe(false)

    const json = serializeMealsToJson(mealsWithFlag, {
      scope: "personal",
      exportedAt: fixedDate,
    })
    const parsed = parseMealsImportJson(json)
    expect(parsed[0].isBigMeal).toBe(true)
    expect("isBigMeal" in parsed[1]).toBe(false)

    const drafts = createReviewDraftItems(parsed)
    expect(drafts[0].isBigMeal).toBe(true)
    expect("isBigMeal" in drafts[1]).toBe(false)

    // Réunir un plat bigMeal avec un plat normal conserve isBigMeal: true
    const { items: merged } = reuniteReviewItems(drafts, ["draft-0", "draft-1"])
    expect(merged[0].isBigMeal).toBe(true)

    // Plan de commit : propage isBigMeal sur toCreate et toUpdate uniquement si true
    const existing: MealWithIngredients[] = [
      {
        id: "cat-1",
        name: "Lasagnes familiales",
        origin: "user",
        ingredients: [],
      },
    ]
    const decisions: ImportDecisions = {
      "catalog:draft-0:cat-1": "replace_existing",
    }
    const conflicts = detectImportConflicts(drafts, existing, decisions)
    const plan = buildImportCommitPlan(drafts, conflicts, decisions)
    expect(plan.toUpdate).toEqual([
      {
        id: "cat-1",
        name: "Lasagnes familiales",
        ingredientNames: [{ name: "Boeuf", quantity: "500g" }],
        isBigMeal: true,
      },
    ])
    expect(plan.toCreate).toEqual([
      {
        name: "Salade niçoise",
        ingredientNames: [{ name: "Thon", quantity: "1 boîte" }],
        origin: "user",
      },
    ])
    expect("isBigMeal" in plan.toCreate[0]).toBe(false)
  })
})
