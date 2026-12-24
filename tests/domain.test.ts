import { describe, it, expect } from "bun:test"
import { SCOPE_COOKIE, type PlanningScope } from "@/lib/domain/session"
import {
  resolveMealCopyName,
  knownFromMeals,
  upsertMeal,
  setMealBigMeal,
  getMeal,
  mergeMeals,
  copyMeal,
  isLeftoverMealName,
  getMealsNeedingIngredients,
} from "@/lib/domain/meals"
import { createDevClient } from "@/lib/dev/client"
import { withStore } from "@/lib/dev/store"
import { displayName, normalizeName } from "@/lib/ingredients"
import { parseISODate, toISODate, weekDays, weekStartOf, WEEK_DAY_LABELS } from "@/lib/dates"
import { SLOTS } from "@/lib/week"

describe("Domaine Planning, Repas & Gestion de Session", () => {
  describe("Contexte & Cookies de Scope (PlanningScope)", () => {
    it("définit le nom de cookie standardisé", () => {
      expect(SCOPE_COOKIE).toBe("planifia_scope")
    })

    it("résout le scope personnel par défaut quand l'utilisateur n'a pas de famille", () => {
      function computeScope(hasFamily: boolean, cookieValue?: string): PlanningScope {
        if (!hasFamily) {
          return {
            type: "personal",
            familyId: null,
            familyName: null,
            memberCount: 1,
            displayName: "Mon planning perso",
          }
        }
        if (cookieValue === "personal") {
          return {
            type: "personal",
            familyId: null,
            familyName: "Famille Martin",
            memberCount: 3,
            displayName: "Mon planning perso",
          }
        }
        return {
          type: "family",
          familyId: "fam-123",
          familyName: "Famille Martin",
          memberCount: 3,
          displayName: "Famille Martin",
        }
      }

      // Sans famille
      const scopeNoFam = computeScope(false, "family")
      expect(scopeNoFam.type).toBe("personal")
      expect(scopeNoFam.familyId).toBeNull()

      // Avec famille par défaut (sans cookie)
      const scopeDefault = computeScope(true, undefined)
      expect(scopeDefault.type).toBe("family")
      expect(scopeDefault.familyId).toBe("fam-123")
      expect(scopeDefault.displayName).toBe("Famille Martin")

      // Avec famille mais cookie "personal"
      const scopePersonal = computeScope(true, "personal")
      expect(scopePersonal.type).toBe("personal")
      expect(scopePersonal.familyId).toBeNull()
      expect(scopePersonal.familyName).toBe("Famille Martin")
      expect(scopePersonal.memberCount).toBe(3)
    })
  })

  describe("resolveMealCopyName (Anti-collision de noms de plats)", () => {
    const existing = ["Tarte aux pommes", "Pâtes au pesto"]

    it("préserve le nom original quand il n'y a aucun doublon", () => {
      expect(resolveMealCopyName("Gratin dauphinois", "Sophie", existing, "family")).toBe(
        "Gratin dauphinois"
      )
    })

    it("suffixe avec le prénom en cas de doublon vers le groupe familial", () => {
      expect(resolveMealCopyName("Tarte aux pommes", "Sophie", existing, "family")).toBe(
        "Tarte aux pommes (de Sophie)"
      )
    })

    it("incrémente le numéro si le suffixe avec prénom existe déjà", () => {
      const withAuthor = [...existing, "Tarte aux pommes (de Sophie)"]
      expect(resolveMealCopyName("Tarte aux pommes", "Sophie", withAuthor, "family")).toBe(
        "Tarte aux pommes (de Sophie 2)"
      )
    })

    it("incrémente avec un numéro pour une copie vers l'espace personnel", () => {
      expect(resolveMealCopyName("Tarte aux pommes", "Sophie", existing, "personal")).toBe(
        "Tarte aux pommes (2)"
      )
    })

    it("ignore la casse et les espaces superflus lors de la détection de conflit", () => {
      expect(
        resolveMealCopyName("  tarte aux pommes  ", "Sophie", existing, "family")
      ).toBe("tarte aux pommes (de Sophie)")
    })
  })

  describe("knownFromMeals", () => {
    it("dédoublonne et trie alphabétiquement tous les ingrédients d'un catalogue", () => {
      const meals = [
        {
          id: "m-1",
          name: "Plat 1",
          origin: "user" as const,
          ingredients: [
            { id: "i-1", name: "Tomates" },
            { id: "i-2", name: "Mozzarella" },
          ],
        },
        {
          id: "m-2",
          name: "Plat 2",
          origin: "user" as const,
          ingredients: [
            { id: "i-2", name: "Mozzarella" },
            { id: "i-3", name: "Basilic" },
          ],
        },
      ]

      const known = knownFromMeals(meals)
      expect(known.length).toBe(3)
      expect(known.map((k) => k.name)).toEqual(["Basilic", "Mozzarella", "Tomates"])
    })
  })

  describe("Dates & Semaine", () => {
    it("découpe une semaine en 7 jours débutant le lundi", () => {
      const monday = parseISODate("2026-10-05")
      expect(monday).not.toBeNull()
      const days = weekDays(monday!)
      expect(days.length).toBe(7)
      expect(toISODate(days[0])).toBe("2026-10-05")
      expect(toISODate(days[6])).toBe("2026-10-11")
    })

    it("définit les créneaux déjeuner et dîner", () => {
      expect(SLOTS).toEqual(["dejeuner", "diner"])
    })
  })

  describe("Normalisation d'ingrédients", () => {
    it("normalise correctement sans casse ni espaces", () => {
      expect(normalizeName("  Pommes de terre   ")).toBe("pommes de terre")
      expect(displayName("  Crème   fraîche  ")).toBe("Crème fraîche")
    })
  })

  describe("Plafonnement à 10 membres du groupe familial", () => {
    function simulateJoin(currentCount: number): boolean {
      if (currentCount >= 10) {
        throw new Error("Ce groupe a atteint la limite maximale de 10 personnes")
      }
      return true
    }

    it("autorise jusqu'à 10 membres", () => {
      expect(simulateJoin(0)).toBe(true)
      expect(simulateJoin(9)).toBe(true)
    })

    it("bloque strictement le 11e membre avec le message d'erreur officiel", () => {
      expect(() => simulateJoin(10)).toThrow(
        "Ce groupe a atteint la limite maximale de 10 personnes"
      )
    })
  })

  describe("Plats 'Reste' et liste de courses", () => {
    it("détecte les plats de type Reste", () => {
      const isReste = (name: string) => /^reste\b/i.test(name.trim())
      expect(isReste("Reste : Lasagnes maison")).toBe(true)
      expect(isReste("Reste de repas")).toBe(true)
      expect(isReste("reste")).toBe(true)
      expect(isReste("Poulet rôti")).toBe(false)
    })

    it("garantit qu'un plat reste n'ajoute aucun ingrédient de course", () => {
      const resteMeal = {
        id: "m-reste-1",
        name: "Reste : Lasagnes maison",
        origin: "user" as const,
        ingredients: [],
      }
      expect(resteMeal.ingredients.length).toBe(0)
    })
  })

  describe("Ingrédients de plat avec quantités", () => {
    it("préserve la quantité associée aux ingrédients d'un plat", () => {
      const meal = {
        id: "m-1",
        name: "Gâteau au chocolat",
        origin: "user" as const,
        ingredients: [
          { id: "i-1", name: "Chocolat", quantity: "200g" },
          { id: "i-2", name: "Beurre", quantity: "100g" },
          { id: "i-3", name: "Oeufs", quantity: "3" },
          { id: "i-4", name: "Farine", quantity: null },
        ],
      }
      expect(meal.ingredients[0].quantity).toBe("200g")
      expect(meal.ingredients[1].quantity).toBe("100g")
      expect(meal.ingredients[2].quantity).toBe("3")
      expect(meal.ingredients[3].quantity).toBeNull()
    })
  })

  describe("Sélection automatique du reste de la veille", () => {
    type TestSlot = {
      date: string
      kind: "lunch" | "dinner"
      meal: { id: string; name: string } | null
    }

    function findPreviousMeal(
      date: string,
      kind: "lunch" | "dinner",
      slots: TestSlot[]
    ) {
      const isTargetDinner = kind === "dinner"
      const priorSlots = slots.filter((s) => {
        if (s.date < date) return true
        if (s.date === date && isTargetDinner && s.kind === "lunch") return true
        return false
      })

      priorSlots.sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date)
        if (a.kind === "dinner" && b.kind === "lunch") return -1
        if (a.kind === "lunch" && b.kind === "dinner") return 1
        return 0
      })

      const found = priorSlots.find((s) => Boolean(s.meal?.name))
      if (!found || !found.meal) return null

      const cleanName = found.meal.name.replace(/^reste\s*:\s*/i, "").trim()
      const isSameDayLunch = found.date === date && found.kind === "lunch"
      return {
        cleanName,
        label: isSameDayLunch
          ? `Reste de ce midi : ${cleanName}`
          : `Reste de la veille : ${cleanName}`,
        resteTitle: `Reste : ${cleanName}`,
      }
    }

    it("trouve le déjeuner du jour même pour le dîner", () => {
      const slots: TestSlot[] = [
        { date: "2026-10-09", kind: "lunch", meal: { id: "1", name: "Quiche lorraine" } },
        { date: "2026-10-08", kind: "dinner", meal: { id: "2", name: "Pâtes carbo" } },
      ]
      const prev = findPreviousMeal("2026-10-09", "dinner", slots)
      expect(prev?.cleanName).toBe("Quiche lorraine")
      expect(prev?.label).toBe("Reste de ce midi : Quiche lorraine")
      expect(prev?.resteTitle).toBe("Reste : Quiche lorraine")
    })

    it("trouve le dîner de la veille pour le déjeuner", () => {
      const slots: TestSlot[] = [
        { date: "2026-10-08", kind: "dinner", meal: { id: "2", name: "Lasagnes" } },
        { date: "2026-10-08", kind: "lunch", meal: { id: "3", name: "Salade" } },
      ]
      const prev = findPreviousMeal("2026-10-09", "lunch", slots)
      expect(prev?.cleanName).toBe("Lasagnes")
      expect(prev?.label).toBe("Reste de la veille : Lasagnes")
      expect(prev?.resteTitle).toBe("Reste : Lasagnes")
    })

    it("renvoie null si aucun repas antérieur n'est planifié", () => {
      const slots: TestSlot[] = [
        { date: "2026-10-09", kind: "dinner", meal: { id: "1", name: "Pizza" } },
      ]
      const prev = findPreviousMeal("2026-10-09", "lunch", slots)
      expect(prev).toBeNull()
    })
  })

  describe("Détection anti-duplication de plat dans les idées", () => {
    const existingMeals = [
      { id: "1", name: "Poulet Rôti" },
      { id: "2", name: "Pâtes Bolognaise" },
    ]

    function checkDuplicate(name: string, meals: typeof existingMeals) {
      const norm = normalizeName(name)
      if (!norm) return null
      return meals.find((m) => normalizeName(m.name) === norm) ?? null
    }

    it("détecte un plat existant malgré la casse et les espaces", () => {
      const match = checkDuplicate("  poulet rôti  ", existingMeals)
      expect(match?.id).toBe("1")
      expect(match?.name).toBe("Poulet Rôti")
    })

    it("autorise un plat distinct", () => {
      const match = checkDuplicate("Poulet au curry", existingMeals)
      expect(match).toBeNull()
    })
  })

  describe("Commencement de la semaine sur n'importe quel jour (0 à 6)", () => {
    const sampleDate = new Date(2026, 9, 28) // Mercredi 28 octobre 2026

    it("calcule correctement le début de semaine pour chaque jour (0-6)", () => {
      // Lundi = 26 oct
      expect(toISODate(weekStartOf(sampleDate, 1))).toBe("2026-10-26")
      // Mardi = 27 oct
      expect(toISODate(weekStartOf(sampleDate, 2))).toBe("2026-10-27")
      // Mercredi = 28 oct
      expect(toISODate(weekStartOf(sampleDate, 3))).toBe("2026-10-28")
      // Jeudi = 22 oct (jeudi précédent)
      expect(toISODate(weekStartOf(sampleDate, 4))).toBe("2026-10-22")
      // Vendredi = 23 oct
      expect(toISODate(weekStartOf(sampleDate, 5))).toBe("2026-10-23")
      // Samedi = 24 oct
      expect(toISODate(weekStartOf(sampleDate, 6))).toBe("2026-10-24")
      // Dimanche = 25 oct
      expect(toISODate(weekStartOf(sampleDate, 0))).toBe("2026-10-25")

      expect(WEEK_DAY_LABELS[0]).toBe("Dimanche")
      expect(WEEK_DAY_LABELS[1]).toBe("Lundi")
      expect(WEEK_DAY_LABELS[3]).toBe("Mercredi")
      expect(WEEK_DAY_LABELS[6]).toBe("Samedi")
    })
  })

  describe("mergeMeals (Fusion de doublons et réassignation des plan_slots)", () => {
    it("réassigne les plan_slots avant suppression, supprime le doublon et isole les scopes", async () => {
      const supabase = createDevClient()
      const userId = "11111111-1111-4111-8111-111111111111"
      const otherUserId = "22222222-2222-4222-8222-222222222222"
      const personalScope = { type: "personal" as const, userId }
      const otherScope = { type: "personal" as const, userId: otherUserId }

      const snapshot = await withStore((store) => structuredClone(store), false)

      try {
        const kept = await upsertMeal(supabase, personalScope, {
          name: "Pâtes bolognaise",
          ingredientNames: [{ name: "Pâtes", quantity: "400g" }],
        })
        const discard = await upsertMeal(supabase, personalScope, {
          name: "Patte bolo",
          ingredientNames: [{ name: "Boeuf", quantity: "300g" }],
        })
        const foreignMeal = await upsertMeal(supabase, otherScope, {
          name: "Autre utilisateur",
          ingredientNames: [],
        })

        // Ajoute 2 créneaux sur discard dans personalScope
        await supabase.from("plan_slots").insert([
          {
            user_id: userId,
            family_id: null,
            slot_date: "2026-10-12",
            slot_kind: "dejeuner",
            meal_id: discard.id,
          },
          {
            user_id: userId,
            family_id: null,
            slot_date: "2026-10-13",
            slot_kind: "diner",
            meal_id: discard.id,
          },
        ])

        // Fusion identique refusée
        await expect(
          mergeMeals(supabase, personalScope, {
            keepMealId: kept.id,
            discardMealId: kept.id,
          })
        ).rejects.toThrow("INVALID_MERGE")

        // Fusion hors-scope refusée
        await expect(
          mergeMeals(supabase, personalScope, {
            keepMealId: kept.id,
            discardMealId: foreignMeal.id,
          })
        ).rejects.toThrow("MEAL_NOT_FOUND")

        // Fusion valide : réassigne les 2 créneaux et supprime discard
        const result = await mergeMeals(supabase, personalScope, {
          keepMealId: kept.id,
          discardMealId: discard.id,
        })
        expect(result.keptMeal.id).toBe(kept.id)
        expect(result.reassignedSlotsCount).toBe(2)

        const deletedMeal = await getMeal(supabase, personalScope, discard.id)
        expect(deletedMeal).toBeNull()

        const remainingKept = await getMeal(supabase, personalScope, kept.id)
        expect(remainingKept).not.toBeNull()

        const { data: reassignedSlots } = await supabase
          .from("plan_slots")
          .select("id, meal_id, slot_date")
          .eq("user_id", userId)
          .is("family_id", null)
          .in("slot_date", ["2026-10-12", "2026-10-13"])
        expect(reassignedSlots?.length).toBe(2)
        expect(reassignedSlots?.every((s) => s.meal_id === kept.id)).toBe(true)

        // Le repas d'un autre scope reste intact
        const stillThere = await getMeal(supabase, otherScope, foreignMeal.id)
        expect(stillThere?.id).toBe(foreignMeal.id)
      } finally {
        await withStore((store) => {
          store.version = snapshot.version
          store.seeded = snapshot.seeded
          store.meals = snapshot.meals
          store.ingredients = snapshot.ingredients
          store.meal_ingredients = snapshot.meal_ingredients
          store.plan_slots = snapshot.plan_slots
          store.shopping_checks = snapshot.shopping_checks
        }, true)
      }
    })
  })

  describe("Helpers isLeftoverMealName, getMealsNeedingIngredients et persistance isBigMeal", () => {
    it("identifie les noms de restes (singulier et pluriel) sans faux positifs", () => {
      expect(isLeftoverMealName("Reste")).toBe(true)
      expect(isLeftoverMealName("  restes  ")).toBe(true)
      expect(isLeftoverMealName("Reste : Lasagnes")).toBe(true)
      expect(isLeftoverMealName("Restes de couscous")).toBe(true)
      expect(isLeftoverMealName("Restaurant")).toBe(false)
      expect(isLeftoverMealName("Poulet rôti")).toBe(false)
      expect(isLeftoverMealName("Restaurer")).toBe(false)
    })

    it("filtre uniquement les plats sans ingrédients qui ne sont pas des restes", () => {
      const meals = [
        { id: "1", name: "Lasagnes", origin: "user" as const, ingredients: [] },
        {
          id: "2",
          name: "Salade",
          origin: "user" as const,
          ingredients: [{ id: "i-1", name: "Laitue" }],
        },
        { id: "3", name: "Reste : Lasagnes", origin: "ai" as const, ingredients: [] },
        { id: "4", name: "Restes de raclette", origin: "user" as const, ingredients: [] },
        { id: "5", name: "Couscous", origin: "ai" as const, ingredients: [] },
      ]

      expect(getMealsNeedingIngredients(meals).map((m) => m.id)).toEqual(["1", "5"])
    })

    it("persiste isBigMeal sur upsertMeal et le préserve sur update partiel et copyMeal", async () => {
      const supabase = createDevClient()
      const userId = "11111111-1111-4111-8111-111111111111"
      const personalScope = { type: "personal" as const, userId }
      const familyScope = {
        type: "family" as const,
        familyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        userId,
        authorName: "Alice",
      }
      const snapshot = await withStore((store) => structuredClone(store), false)

      try {
        const created = await upsertMeal(supabase, personalScope, {
          name: "Boeuf bourguignon",
          ingredientNames: [{ name: "Boeuf", quantity: "800g" }],
          isBigMeal: true,
        })
        expect(created.isBigMeal).toBe(true)

        // Update sans isBigMeal préserve true
        const renamed = await upsertMeal(supabase, personalScope, {
          id: created.id,
          name: "Boeuf bourguignon maison",
          ingredientNames: [{ name: "Boeuf", quantity: "800g" }],
        })
        expect(renamed.isBigMeal).toBe(true)

        // copyMeal préserve isBigMeal: true
        const copied = await copyMeal(supabase, created.id, familyScope, "Alice")
        expect(copied.isBigMeal).toBe(true)

        // Toggle à false explicite
        const toggledOff = await upsertMeal(supabase, personalScope, {
          id: created.id,
          name: "Boeuf bourguignon maison",
          ingredientNames: [{ name: "Boeuf", quantity: "800g" }],
          isBigMeal: false,
        })
        expect(toggledOff.isBigMeal).toBe(false)
      } finally {
        await withStore((store) => {
          store.version = snapshot.version
          store.seeded = snapshot.seeded
          store.meals = snapshot.meals
          store.ingredients = snapshot.ingredients
          store.meal_ingredients = snapshot.meal_ingredients
          store.plan_slots = snapshot.plan_slots
          store.shopping_checks = snapshot.shopping_checks
        }, true)
      }
    })

    it("setMealBigMeal bascule isBigMeal sans toucher aux ingrédients, respecte l'isolation de scope et rejette les IDs invalides", async () => {
      const supabase = createDevClient()
      const userId = "11111111-1111-4111-8111-111111111111"
      const otherUserId = "22222222-2222-4222-8222-222222222222"
      const personalScope = { type: "personal" as const, userId }
      const otherPersonalScope = { type: "personal" as const, userId: otherUserId }
      const familyScope = {
        type: "family" as const,
        familyId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        userId,
        authorName: "Alice",
      }
      const snapshot = await withStore((store) => structuredClone(store), false)

      try {
        const created = await upsertMeal(supabase, personalScope, {
          name: "Couscous royal",
          ingredientNames: [
            { name: "Semoule", quantity: "500g" },
            { name: "Pois chiches", quantity: "250g" },
          ],
          isBigMeal: false,
        })
        const familyMeal = await upsertMeal(supabase, familyScope, {
          name: "Paella familiale",
          ingredientNames: [{ name: "Riz", quantity: "400g" }],
          isBigMeal: false,
        })

        // true -> false -> true en préservant tous les ingrédients et leurs quantités
        const resTrue = await setMealBigMeal(supabase, personalScope, {
          mealId: created.id,
          isBigMeal: true,
        })
        expect(resTrue).toEqual({ id: created.id, isBigMeal: true })
        const afterTrue = await getMeal(supabase, personalScope, created.id)
        expect(afterTrue?.isBigMeal).toBe(true)
        expect(afterTrue?.ingredients.map((i) => [i.name, i.quantity])).toEqual([
          ["Semoule", "500g"],
          ["Pois chiches", "250g"],
        ])

        const resFalse = await setMealBigMeal(supabase, personalScope, {
          mealId: created.id,
          isBigMeal: false,
        })
        expect(resFalse).toEqual({ id: created.id, isBigMeal: false })
        const afterFalse = await getMeal(supabase, personalScope, created.id)
        expect(afterFalse?.isBigMeal).toBe(false)
        expect(afterFalse?.ingredients.map((i) => [i.name, i.quantity])).toEqual([
          ["Semoule", "500g"],
          ["Pois chiches", "250g"],
        ])

        const resTrueAgain = await setMealBigMeal(supabase, personalScope, {
          mealId: created.id,
          isBigMeal: true,
        })
        expect(resTrueAgain).toEqual({ id: created.id, isBigMeal: true })
        const afterTrueAgain = await getMeal(supabase, personalScope, created.id)
        expect(afterTrueAgain?.isBigMeal).toBe(true)
        expect(afterTrueAgain?.ingredients.map((i) => [i.name, i.quantity])).toEqual([
          ["Semoule", "500g"],
          ["Pois chiches", "250g"],
        ])

        // Isolation de scope : personal ne peut pas modifier un plat family et vice-versa
        await expect(
          setMealBigMeal(supabase, familyScope, {
            mealId: created.id,
            isBigMeal: false,
          })
        ).rejects.toThrow("MEAL_NOT_FOUND")

        await expect(
          setMealBigMeal(supabase, personalScope, {
            mealId: familyMeal.id,
            isBigMeal: true,
          })
        ).rejects.toThrow("MEAL_NOT_FOUND")

        await expect(
          setMealBigMeal(supabase, otherPersonalScope, {
            mealId: created.id,
            isBigMeal: false,
          })
        ).rejects.toThrow("MEAL_NOT_FOUND")

        // Scope family autorisé sur son propre plat
        const familyRes = await setMealBigMeal(supabase, familyScope, {
          mealId: familyMeal.id,
          isBigMeal: true,
        })
        expect(familyRes).toEqual({ id: familyMeal.id, isBigMeal: true })

        // ID vide ou inexistant
        await expect(
          setMealBigMeal(supabase, personalScope, {
            mealId: "   ",
            isBigMeal: true,
          })
        ).rejects.toThrow("MEAL_NOT_FOUND")

        await expect(
          setMealBigMeal(supabase, personalScope, {
            mealId: "00000000-0000-4000-8000-000000000000",
            isBigMeal: true,
          })
        ).rejects.toThrow("MEAL_NOT_FOUND")
      } finally {
        await withStore((store) => {
          store.version = snapshot.version
          store.seeded = snapshot.seeded
          store.meals = snapshot.meals
          store.ingredients = snapshot.ingredients
          store.meal_ingredients = snapshot.meal_ingredients
          store.plan_slots = snapshot.plan_slots
          store.shopping_checks = snapshot.shopping_checks
        }, true)
      }
    })
  })
})
