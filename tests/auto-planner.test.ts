import { describe, it, expect } from "bun:test"
import {
  analyzeMealProfile,
  applyRerollToProposals,
  formatLeftoverMealName,
  generateWeekPlanProposal,
  getNextChronologicalSlot,
  rerollSlot,
  type PlanProposal,
} from "@/lib/ai/auto-planner"
import type { WeekSlot } from "@/lib/domain/slots"
import type { MealWithIngredients } from "@/lib/domain/meals"
import { SLOTS } from "@/lib/week"

describe("Auto-planner Magic Fill (Équilibrage & Planification locale)", () => {
  describe("analyzeMealProfile", () => {
    it("détecte le profil poisson", () => {
      const profile = analyzeMealProfile("Pavé de saumon", ["Saumon", "Riz", "Citron"])
      expect(profile.category).toBe("poisson")
      expect(profile.isLight).toBe(true)
    })

    it("détecte le profil viande", () => {
      const profile = analyzeMealProfile("Escalope de poulet à la crème", [
        "Poulet",
        "Crème fraîche",
        "Champignons",
      ])
      expect(profile.category).toBe("viande")
      expect(profile.isLight).toBe(false)
    })

    it("détecte le profil féculent dominant", () => {
      const profile = analyzeMealProfile("Pâtes au pesto", ["Pâtes", "Pesto", "Parmesan"])
      expect(profile.category).toBe("feculent")
    })

    it("détecte le profil végétarien", () => {
      const profile = analyzeMealProfile("Curry de pois chiches", [
        "Pois chiches",
        "Lait de coco",
        "Épinards",
      ])
      expect(profile.category).toBe("vege")
      expect(profile.isLight).toBe(true)
    })
  })

  describe("generateWeekPlanProposal", () => {
    const dates = [
      "2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08",
      "2026-10-09", "2026-10-10", "2026-10-11",
    ]
    const emptySlots: WeekSlot[] = dates.flatMap((date) =>
      SLOTS.map((kind) => ({ slot_date: date, slot_kind: kind, meal: null }))
    )

    it("génère 14 créneaux équilibrés pour une semaine entièrement vide", () => {
      const proposals = generateWeekPlanProposal({
        slots: emptySlots,
        catalogMeals: [],
        options: { mode: "balanced" },
      })

      expect(proposals.length).toBe(14)

      // Zéro doublon
      const names = new Set(proposals.map((p) => p.meal.name.toLowerCase()))
      expect(names.size).toBe(14)
    })

    it("respecte le mode 100% végétarien", () => {
      const proposals = generateWeekPlanProposal({
        slots: emptySlots,
        catalogMeals: [],
        options: { mode: "vegetarian" },
      })

      expect(proposals.length).toBe(14)
      const hasMeatOrFish = proposals.some(
        (p) => p.meal.category === "viande" || p.meal.category === "poisson"
      )
      expect(hasMeatOrFish).toBe(false)
    })

    it("ne remplit que les créneaux vides et préserve les repas existants", () => {
      const partiallyFilled: WeekSlot[] = emptySlots.map((s, idx) => {
        if (idx === 0) {
          return { ...s, meal: { id: "m-1", name: "Salade César au poulet grillé" } }
        }
        if (idx === 3) {
          return { ...s, meal: { id: "m-2", name: "Pavé de saumon et poêlée de courgettes" } }
        }
        return s
      })

      const proposals = generateWeekPlanProposal({
        slots: partiallyFilled,
        catalogMeals: [],
        options: { mode: "balanced" },
      })

      expect(proposals.length).toBe(12)

      // Ne repropose pas les repas déjà existants
      const names = proposals.map((p) => p.meal.name.toLowerCase())
      expect(names).not.toContain("salade césar au poulet grillé")
      expect(names).not.toContain("pavé de saumon et poêlée de courgettes")
    })

    it("intègre en priorité les recettes du carnet de l'utilisateur", () => {
      const userCatalog: MealWithIngredients[] = [
        { id: "c-1", name: "Tarte tatin aux tomates", ingredients: [], origin: "user" },
        { id: "c-2", name: "Blanquette de veau maison", ingredients: [], origin: "user" },
        { id: "c-3", name: "Soupe de nouilles ramen", ingredients: [], origin: "user" },
      ]

      const proposals = generateWeekPlanProposal({
        slots: emptySlots,
        catalogMeals: userCatalog,
        options: { mode: "balanced" },
      })

      const fromCatalog = proposals.filter((p) => p.meal.origin === "catalog")
      expect(fromCatalog.length).toBe(3)
      expect(fromCatalog.map((p) => p.meal.id)).toContain("c-1")
      expect(fromCatalog.map((p) => p.meal.id)).toContain("c-2")
      expect(fromCatalog.map((p) => p.meal.id)).toContain("c-3")
    })

    it("applique strictement la consigne 'que du poisson dans la semaine'", () => {
      const proposals = generateWeekPlanProposal({
        slots: emptySlots,
        catalogMeals: [],
        options: { stockOrCravings: "que du poisson dans la semaine", onlyCatalog: false },
      })

      expect(proposals.length).toBe(14)
      for (const p of proposals) {
        expect(p.meal.category).toBe("poisson")
      }
    })

    it("remplit tous les créneaux même avec un carnet réduit en mode carnet uniquement", () => {
      const miniCatalog: MealWithIngredients[] = [
        {
          id: "m-1",
          name: "Risotto aux champignons",
          origin: "user",
          ingredients: [{ id: "i-1", name: "Riz" }],
        },
        {
          id: "m-2",
          name: "Pâtes au pesto",
          origin: "user",
          ingredients: [{ id: "i-2", name: "Pesto" }],
        },
      ]
      const proposals = generateWeekPlanProposal({
        slots: emptySlots,
        catalogMeals: miniCatalog,
        options: { onlyCatalog: true },
      })

      expect(proposals.length).toBe(14)
      for (const p of proposals) {
        expect(["m-1", "m-2"]).toContain(p.meal.id!)
      }
    })
  })

  describe("rerollSlot", () => {
    it("permet de relancer un créneau sans collision avec les autres repas", () => {
      const dates = ["2026-10-05", "2026-10-06"]
      const slots: WeekSlot[] = dates.flatMap((date) =>
        SLOTS.map((kind) => ({ slot_date: date, slot_kind: kind, meal: null }))
      )

      const proposals = generateWeekPlanProposal({
        slots,
        catalogMeals: [],
        options: { mode: "balanced" },
      })

      const target = proposals[0]
      const rerolled = rerollSlot({
        slot: { date: target.date, kind: target.kind },
        currentMealName: target.meal.name,
        proposals,
        catalogMeals: [],
        options: { mode: "balanced" },
      })

      expect(rerolled).not.toBeNull()
      expect(rerolled?.name.toLowerCase()).not.toBe(target.meal.name.toLowerCase())

      // Vérifier l'absence de conflit avec les créneaux restants
      const otherNames = proposals.slice(1).map((p) => p.meal.name.toLowerCase())
      expect(otherNames).not.toContain(rerolled!.name.toLowerCase())
    })

    it("respecte scrupuleusement l'option stockOrCravings lors d'un reroll de plat unique", () => {
      const proposals = [
        {
          date: "2026-10-05",
          kind: "diner" as const,
          meal: { name: "Pizza", ingredients: ["Pâte", "Tomate"], origin: "ai" as const, category: "feculent" as const, isLight: false },
        },
      ]

      const rerolled = rerollSlot({
        slot: { date: "2026-10-05", kind: "diner" },
        currentMealName: "Pizza",
        proposals,
        catalogMeals: [],
        options: {
          mode: "balanced",
          onlyCatalog: false,
          stockOrCravings: "envie de poulet",
        },
      })

      expect(rerolled).not.toBeNull()
      const text = `${rerolled!.name} ${rerolled!.ingredients.join(" ")}`.toLowerCase()
      expect(text.includes("poulet") || rerolled!.category === "viande").toBe(true)
    })

    it("respecte onlyCatalog et recycle parmi le carnet si les plats uniques sont épuisés", () => {
      const catalog: MealWithIngredients[] = [
        {
          id: "c-1",
          name: "Gratin dauphinois",
          origin: "user",
          ingredients: [{ id: "i-1", name: "Pommes de terre", quantity: null }],
        },
        {
          id: "c-2",
          name: "Soupe de potimarron",
          origin: "user",
          ingredients: [{ id: "i-2", name: "Potimarron", quantity: null }],
        },
      ]

      const proposals = [
        {
          date: "2026-10-05",
          kind: "dejeuner" as const,
          meal: { id: "c-1", name: "Gratin dauphinois", ingredients: ["Pommes de terre"], origin: "catalog" as const, category: "feculent" as const, isLight: false },
        },
        {
          date: "2026-10-05",
          kind: "diner" as const,
          meal: { id: "c-2", name: "Soupe de potimarron", ingredients: ["Potimarron"], origin: "catalog" as const, category: "vege" as const, isLight: true },
        },
      ]

      // Relance le déjeuner (qui était Gratin dauphinois) en mode carnet uniquement
      const rerolled = rerollSlot({
        slot: { date: "2026-10-05", kind: "dejeuner" },
        currentMealName: "Gratin dauphinois",
        proposals,
        catalogMeals: catalog,
        options: {
          onlyCatalog: true,
        },
      })

      expect(rerolled).not.toBeNull()
      expect(rerolled!.origin).toBe("catalog")
      expect(["c-1", "c-2"]).toContain(rerolled!.id!)
    })
  })

  describe("Gros plats (isBigMeal) et restes automatiques", () => {
    it("calcule le créneau chronologique suivant et formate le nom du reste", () => {
      expect(getNextChronologicalSlot("2026-10-05", "dejeuner")).toEqual({
        date: "2026-10-05",
        kind: "diner",
      })
      expect(getNextChronologicalSlot("2026-10-31", "diner")).toEqual({
        date: "2026-11-01",
        kind: "dejeuner",
      })
      expect(getNextChronologicalSlot("not-a-date", "dejeuner")).toBeNull()

      expect(formatLeftoverMealName("  Lasagnes maison  ")).toBe("Reste : Lasagnes maison")
      const longName = "A".repeat(90)
      expect(formatLeftoverMealName(longName).length <= 80).toBe(true)
      expect(formatLeftoverMealName(longName).startsWith("Reste : ")).toBe(true)
    })

    it("exclut les plats 'Reste' du carnet et planifie automatiquement le reste sur le créneau suivant", () => {
      // Créneaux volontairement dans le désordre pour vérifier le tri chronologique
      const slots: WeekSlot[] = [
        { slot_date: "2026-10-06", slot_kind: "dejeuner", meal: null },
        { slot_date: "2026-10-05", slot_kind: "diner", meal: null },
        { slot_date: "2026-10-05", slot_kind: "dejeuner", meal: null },
        { slot_date: "2026-10-06", slot_kind: "diner", meal: null },
      ]
      const catalog: MealWithIngredients[] = [
        {
          id: "big-1",
          name: "Lasagnes bolognaise",
          origin: "user",
          isBigMeal: true,
          ingredients: [{ id: "i-1", name: "Boeuf haché" }],
        },
        {
          id: "leftover-1",
          name: "Reste : Couscous",
          origin: "ai",
          ingredients: [],
        },
        {
          id: "leftover-2",
          name: "Restes de poulet",
          origin: "user",
          ingredients: [],
        },
      ]

      const proposals = generateWeekPlanProposal({
        slots,
        catalogMeals: catalog,
        options: { mode: "balanced" },
      })

      expect(proposals.length).toBe(4)
      // Aucun plat "Reste" issu du carnet ne doit être tiré
      expect(proposals.some((p) => p.meal.id === "leftover-1" || p.meal.id === "leftover-2")).toBe(false)

      // Tri chronologique garanti
      expect(proposals.map((p) => `${p.date}:${p.kind}`)).toEqual([
        "2026-10-05:dejeuner",
        "2026-10-05:diner",
        "2026-10-06:dejeuner",
        "2026-10-06:diner",
      ])

      const bigIndex = proposals.findIndex((p) => p.meal.id === "big-1")
      expect(bigIndex).toBeGreaterThanOrEqual(0)
      expect(bigIndex < 3).toBe(true)
      const leftoverSlot = proposals[bigIndex + 1]
      expect(leftoverSlot.meal.name).toBe("Reste : Lasagnes bolognaise")
      expect(leftoverSlot.meal.ingredients).toEqual([])
      expect(leftoverSlot.meal.isLeftover).toBe(true)
      expect(leftoverSlot.meal.leftoverOf).toBe("Lasagnes bolognaise")
      expect(leftoverSlot.meal.origin).toBe("ai")
    })

    it("enchaîne dîner gros plat -> déjeuner du lendemain en reste", () => {
      const slots: WeekSlot[] = [
        { slot_date: "2026-10-05", slot_kind: "dejeuner", meal: { id: "occ", name: "Déjà pris" } },
        { slot_date: "2026-10-05", slot_kind: "diner", meal: null },
        { slot_date: "2026-10-06", slot_kind: "dejeuner", meal: null },
      ]
      const catalog: MealWithIngredients[] = [
        {
          id: "big-pot",
          name: "Pot-au-feu",
          origin: "user",
          isBigMeal: true,
          ingredients: [{ id: "i-1", name: "Boeuf" }],
        },
      ]

      const proposals = generateWeekPlanProposal({
        slots,
        catalogMeals: catalog,
        options: { onlyCatalog: true },
      })

      expect(proposals.length).toBe(2)
      expect(proposals[0].date).toBe("2026-10-05")
      expect(proposals[0].kind).toBe("diner")
      expect(proposals[0].meal.id).toBe("big-pot")
      expect(proposals[0].meal.name).toBe("Pot-au-feu")
      expect(proposals[0].meal.isBigMeal).toBe(true)

      expect(proposals[1].date).toBe("2026-10-06")
      expect(proposals[1].kind).toBe("dejeuner")
      expect(proposals[1].meal.name).toBe("Reste : Pot-au-feu")
      expect(proposals[1].meal.ingredients).toEqual([])
      expect(proposals[1].meal.isLeftover).toBe(true)
      expect(proposals[1].meal.leftoverOf).toBe("Pot-au-feu")
    })

    it("évite un gros plat avant un créneau occupé ou en fin de semaine, et ne crée jamais de reste hors semaine", () => {
      const slots: WeekSlot[] = [
        { slot_date: "2026-10-05", slot_kind: "dejeuner", meal: null },
        { slot_date: "2026-10-05", slot_kind: "diner", meal: { id: "occ", name: "Restaurant" } },
        { slot_date: "2026-10-11", slot_kind: "diner", meal: null },
      ]
      const catalog: MealWithIngredients[] = [
        {
          id: "big-1",
          name: "Choucroute garnie",
          origin: "user",
          isBigMeal: true,
          ingredients: [{ id: "i-1", name: "Chou" }],
        },
        {
          id: "reg-1",
          name: "Omelette nature",
          origin: "user",
          isBigMeal: false,
          ingredients: [{ id: "i-2", name: "Oeufs" }],
        },
      ]

      const proposals = generateWeekPlanProposal({
        slots,
        catalogMeals: catalog,
        options: { onlyCatalog: true },
      })

      expect(proposals.length).toBe(2)
      expect(proposals.every((p) => p.meal.id === "reg-1")).toBe(true)
      expect(proposals.some((p) => p.meal.isLeftover)).toBe(false)

      // Si seul un gros plat existe dans le carnet en mode onlyCatalog sur le dernier créneau,
      // il peut être choisi en dernier recours mais ne planifie aucun reste hors semaine.
      const fallbackOnlyBig = generateWeekPlanProposal({
        slots: [{ slot_date: "2026-10-11", slot_kind: "diner", meal: null }],
        catalogMeals: [catalog[0]],
        options: { onlyCatalog: true },
      })
      expect(fallbackOnlyBig.length).toBe(1)
      expect(fallbackOnlyBig[0].meal.id).toBe("big-1")
    })

    it("rerollSlot exclut les restes du carnet et respecte allowBigMeal: false", () => {
      const catalog: MealWithIngredients[] = [
        {
          id: "big-1",
          name: "Couscous royal",
          origin: "user",
          isBigMeal: true,
          ingredients: [{ id: "i-1", name: "Semoule" }],
        },
        {
          id: "reg-1",
          name: "Salade verte",
          origin: "user",
          isBigMeal: false,
          ingredients: [{ id: "i-2", name: "Salade" }],
        },
        {
          id: "leftover-1",
          name: "Reste : Gratin",
          origin: "ai",
          ingredients: [],
        },
      ]

      for (let i = 0; i < 10; i++) {
        const picked = rerollSlot({
          slot: { date: "2026-10-11", kind: "diner" },
          currentMealName: "Plat actuel",
          proposals: [
            {
              date: "2026-10-11",
              kind: "diner",
              meal: {
                name: "Plat actuel",
                ingredients: [],
                origin: "ai",
                category: "vege",
                isLight: true,
              },
            },
          ],
          catalogMeals: catalog,
          options: { onlyCatalog: true },
          allowBigMeal: false,
        })
        expect(picked?.id).toBe("reg-1")
      }
    })

    it("applyRerollToProposals synchronise les restes lors du remplacement vers ou depuis un gros plat", () => {
      const catalogWithBigOnly: MealWithIngredients[] = [
        {
          id: "big-new",
          name: "Cassoulet toulousain",
          origin: "user",
          isBigMeal: true,
          ingredients: [{ id: "i-1", name: "Haricots blancs" }],
        },
      ]

      const initial: PlanProposal[] = [
        {
          date: "2026-10-05",
          kind: "dejeuner",
          meal: {
            name: "Salade de tomates",
            ingredients: ["Tomates"],
            origin: "ai",
            category: "vege",
            isLight: true,
          },
        },
        {
          date: "2026-10-05",
          kind: "diner",
          meal: {
            id: "big-old",
            name: "Blanquette de veau",
            ingredients: ["Veau"],
            origin: "catalog",
            category: "viande",
            isLight: false,
            isBigMeal: true,
          },
        },
        {
          date: "2026-10-06",
          kind: "dejeuner",
          meal: {
            name: "Reste : Blanquette de veau",
            ingredients: [],
            origin: "ai",
            category: "viande",
            isLight: false,
            isLeftover: true,
            leftoverOf: "Blanquette de veau",
          },
        },
      ]

      // 1. Reroll du créneau 0 vers un gros plat -> créneau 1 devient Reste : Cassoulet
      //    et le reste orphelin au créneau 2 (ex-reste de Blanquette) est remplacé par un plat normal !
      const step1 = applyRerollToProposals({
        index: 0,
        proposals: initial,
        catalogMeals: [
          ...catalogWithBigOnly,
          {
            id: "reg-rescue",
            name: "Omelette aux fines herbes",
            origin: "user",
            isBigMeal: false,
            ingredients: [{ id: "i-2", name: "Oeufs" }],
          },
        ],
        options: { onlyCatalog: true, stockOrCravings: "cassoulet" },
      })

      expect(step1).not.toBeNull()
      // Tableau d'entrée non muté
      expect(initial[0].meal.name).toBe("Salade de tomates")
      expect(step1!.replacement.name).toBe("Cassoulet toulousain")
      expect(step1!.proposals[0].meal.isBigMeal).toBe(true)
      expect(step1!.proposals[1].meal.name).toBe("Reste : Cassoulet toulousain")
      expect(step1!.proposals[1].meal.isLeftover).toBe(true)
      expect(Boolean(step1!.proposals[2].meal.isLeftover)).toBe(false)
      expect(step1!.proposals[2].meal.name).not.toBe("Reste : Blanquette de veau")

      // 2. Reroll du gros plat au créneau 0 vers un plat normal -> le reste au créneau 1 est remplacé par un plat normal
      const step2 = applyRerollToProposals({
        index: 0,
        proposals: step1!.proposals,
        catalogMeals: [
          {
            id: "reg-a",
            name: "Velouté de carottes",
            origin: "user",
            isBigMeal: false,
            ingredients: [{ id: "i-3", name: "Carottes" }],
          },
          {
            id: "reg-b",
            name: "Tartines d'avocat",
            origin: "user",
            isBigMeal: false,
            ingredients: [{ id: "i-4", name: "Avocat" }],
          },
        ],
        options: { onlyCatalog: true },
      })

      expect(step2).not.toBeNull()
      expect(Boolean(step2!.proposals[0].meal.isBigMeal)).toBe(false)
      expect(Boolean(step2!.proposals[1].meal.isLeftover)).toBe(false)
      expect(step2!.proposals[1].meal.name).not.toBe("Reste : Cassoulet toulousain")
    })
  })
})
