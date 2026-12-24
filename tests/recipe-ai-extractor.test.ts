import { describe, expect, it, afterEach } from "bun:test"
import {
  MAX_RECIPE_TEXT_LENGTH,
  RECIPE_VISION_PROMPT,
  buildRecipeTextPrompt,
  extractRecipesFromTextWithFallback,
  formatExtractedRecipesAsText,
  parseExtractedRecipesJson,
  readRecipeJsonPayload,
} from "@/lib/ai/recipe-ai-extractor"
import { extractRecipesFromTextLocal } from "@/lib/ai/recipe-extractor"

const VALID_CF_ACCOUNT = "0123456789abcdef0123456789abcdef"

describe("Extraction dédiée de recettes IA & locale (recipe-ai-extractor)", () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  describe("prompts & constantes", () => {
    it("expose MAX_RECIPE_TEXT_LENGTH = 25000 et des prompts JSON stricts en français", () => {
      expect(MAX_RECIPE_TEXT_LENGTH).toBe(25000)
      expect(RECIPE_VISION_PROMPT).toContain('"recipes"')
      expect(RECIPE_VISION_PROMPT).toContain('"ingredients"')

      const prompt = buildRecipeTextPrompt("Tarte aux pommes\n- 4 pommes")
      expect(prompt).toContain("Tarte aux pommes")
      expect(prompt).toContain('"recipes"')
    })
  })

  describe("parseExtractedRecipesJson", () => {
    it("parse 1 recette ou plusieurs recettes entourées de balises markdown", () => {
      const raw = [
        "Voici les recettes extraites :",
        "```json",
        JSON.stringify({
          recipes: [
            {
              title: "**Tarte aux poireaux**",
              ingredients: [
                { name: "3 poireaux émincés", quantity: "3" },
                { name: "Poireaux", quantity: "2" },
                { name: "200g de chèvre" },
                "1 pâte brisée",
                { name: "Crème fraîche", quantity: "20cl" },
              ],
            },
            {
              title: "Salade verte simple",
              ingredients: [],
            },
          ],
        }),
        "```",
      ].join("\n")

      const recipes = parseExtractedRecipesJson(raw, "image")
      expect(recipes.length).toBe(2)

      expect(recipes[0]).toEqual({
        title: "Tarte aux poireaux",
        ingredients: ["Poireaux", "Chèvre", "Pâte brisée", "Crème fraîche"],
        detailedIngredients: [
          { name: "Poireaux", quantity: "3", raw: "3 Poireaux" },
          { name: "Chèvre", quantity: "200g", raw: "200g Chèvre" },
          { name: "Pâte brisée", quantity: "1", raw: "1 Pâte brisée" },
          { name: "Crème fraîche", quantity: "20cl", raw: "20cl Crème fraîche" },
        ],
        source: "image",
        isDefaultRecipe: false,
        recipeSource: "extracted",
      })

      expect(recipes[1]).toEqual({
        title: "Salade verte simple",
        ingredients: [],
        detailedIngredients: [],
        source: "image",
        isDefaultRecipe: false,
        recipeSource: "none",
      })
    })

    it("plafonne à 40 recettes, 50 ingrédients par recette et respecte les bornes de longueur", () => {
      const manyIngredients = Array.from({ length: 65 }, (_, idx) => ({
        name: `Ingrédient numéro ${idx + 1}`,
        quantity: `${idx + 1}0g`,
      }))
      const manyRecipes = Array.from({ length: 45 }, (_, idx) => ({
        title: idx === 0 ? `Recette ${"très longue ".repeat(10)}` : `Recette ${idx + 1}`,
        ingredients:
          idx === 0
            ? [
                ...manyIngredients,
                { name: "x", quantity: "1" },
                { name: "A".repeat(95), quantity: "10g" },
              ]
            : [{ name: "Tomates", quantity: "Q".repeat(50) }],
      }))

      // Ajouter aussi une recette avec titre trop court
      const payload = JSON.stringify({
        recipes: [{ title: "A", ingredients: [{ name: "Beurre", quantity: "20g" }] }, ...manyRecipes],
      })

      const parsed = parseExtractedRecipesJson(payload, "text")
      expect(parsed.length).toBe(40)
      expect(parsed[0].title.length <= 80).toBe(true)
      expect(parsed[0].detailedIngredients.length).toBe(50)
      expect(parsed[1].detailedIngredients[0]).toEqual({
        name: "Tomates",
        raw: "Tomates",
      })
    })

    it("retourne une liste vide pour du JSON vide, malformé ou hors schéma", () => {
      expect(parseExtractedRecipesJson("", "text")).toEqual([])
      expect(parseExtractedRecipesJson("{invalid json", "text")).toEqual([])
      expect(parseExtractedRecipesJson("aucun objet ici", "image")).toEqual([])
      expect(parseExtractedRecipesJson(JSON.stringify({ wrong: [] }), "image")).toEqual([])
      expect(parseExtractedRecipesJson(JSON.stringify({ recipes: [] }), "image")).toEqual([])
    })

    it("filtre les titres ressemblant à un refus ou une erreur IA dans readRecipeJsonPayload", () => {
      const payload = readRecipeJsonPayload(
        JSON.stringify({
          recipes: [
            { title: "Désolé, impossible de lire l'image", ingredients: [] },
            { title: "Utilisez l'onglet Texte", ingredients: [] },
            { title: "Quiche lorraine", ingredients: [{ name: "Lardons", quantity: "200g" }] },
          ],
        }),
        "image"
      )
      expect(payload.isJson).toBe(true)
      expect(payload.recipes.map((r) => r.title)).toEqual(["Quiche lorraine"])
    })

    it("reconnaît un payload JSON d'erreur explicite { recipes: [], error } sans faux plats", () => {
      const payload = readRecipeJsonPayload(
        JSON.stringify({ recipes: [], error: "La photo est trop floue pour être lue." }),
        "image"
      )
      expect(payload).toEqual({
        isJson: true,
        recipes: [],
        error: "La photo est trop floue pour être lue.",
      })

      const plain = readRecipeJsonPayload("Tarte aux pommes\n- 4 pommes", "text")
      expect(plain).toEqual({ isJson: false, recipes: [] })
    })
  })

  describe("extractRecipesFromTextLocal", () => {
    it("extrait une recette unique avec ses ingrédients réels", () => {
      const text = `Gratin de courgettes
Ingrédients :
- 3 courgettes
- 20cl de crème fraîche
- 100g d'emmental râpé

Préparation :
Couper les courgettes et enfourner 35 minutes.`

      const batch = extractRecipesFromTextLocal(text, "text")
      expect(batch.kind).toBe("single")
      expect(batch.meals.length).toBe(1)
      expect(batch.meals[0].title).toBe("Gratin de courgettes")
      expect(batch.meals[0].isDefaultRecipe).toBe(false)
      expect(batch.meals[0].recipeSource).toBe("extracted")
      expect(batch.meals[0].ingredients).toEqual(["Courgettes", "Crème fraîche", "Emmental"])
    })

    it("découpe plusieurs recettes séparées par des titres markdown (# / ##)", () => {
      const text = `## Tarte aux pommes
### Ingrédients
- 4 pommes
- 1 pâte brisée
- 50g de sucre
### Préparation
Éplucher et cuire 30 minutes.

## Quiche lorraine
### Ingrédients
- 1 pâte brisée
- 200g de lardons
- 3 oeufs`

      const batch = extractRecipesFromTextLocal(text, "text")
      expect(batch.kind).toBe("list")
      expect(batch.meals.length).toBe(2)
      expect(batch.meals[0].title).toBe("Tarte aux pommes")
      expect(batch.meals[0].ingredients).toEqual(["Pommes", "Pâte brisée", "Sucre"])
      expect(batch.meals[0].isDefaultRecipe).toBe(false)
      expect(batch.meals[0].recipeSource).toBe("extracted")

      expect(batch.meals[1].title).toBe("Quiche lorraine")
      expect(batch.meals[1].ingredients).toEqual(["Pâte brisée", "Lardons", "Oeufs"])
      expect(batch.meals[1].isDefaultRecipe).toBe(false)
      expect(batch.meals[1].recipeSource).toBe("extracted")
    })

    it("découpe plusieurs recettes séparées par des sections Ingrédients successives", () => {
      const text = `Velouté de potimarron
Ingrédients :
- 1 potimarron
- 2 pommes de terre
- 20cl de crème fraîche
Préparation :
Faire cuire et mixer.

Poulet basquaise

Ingrédients :
- 4 cuisses de poulet
- 2 poivrons
- 4 tomates
Préparation :
Mijoter 45 minutes.`

      const batch = extractRecipesFromTextLocal(text, "text")
      expect(batch.kind).toBe("list")
      expect(batch.meals.length).toBe(2)
      expect(batch.meals[0].title).toBe("Velouté de potimarron")
      expect(batch.meals[0].ingredients).toEqual(["Potimarron", "Pommes de terre", "Crème fraîche"])
      expect(batch.meals[1].title).toBe("Poulet basquaise")
      expect(batch.meals[1].ingredients).toEqual(["Cuisses de poulet", "Poivrons", "Tomates"])
    })

    it("découpe plusieurs recettes séparées par des séparateurs horizontaux ---", () => {
      const text = `Omelette aux fines herbes
- 4 oeufs
- 20g de beurre
---
Salade niçoise
- 1 boîte de thon
- 3 tomates`

      const batch = extractRecipesFromTextLocal(text, "text")
      expect(batch.kind).toBe("list")
      expect(batch.meals.length).toBe(2)
      expect(batch.meals[0].title).toBe("Omelette aux fines herbes")
      expect(batch.meals[1].title).toBe("Salade niçoise")
    })

    it("parse les blocs === PLAT : === et n'invente JAMAIS d'ingrédients pour un bloc vide", () => {
      const text = `=== PLAT : Quiche lorraine ===
Ingrédients :
- 1 pâte brisée
- 200g lardons

=== PLAT : Lasagnes maison ===
(Aucun ingrédient renseigné)`

      const batch = extractRecipesFromTextLocal(text, "text")
      expect(batch.kind).toBe("list")
      expect(batch.meals.length).toBe(2)

      expect(batch.meals[0].title).toBe("Quiche lorraine")
      expect(batch.meals[0].isDefaultRecipe).toBe(false)
      expect(batch.meals[0].recipeSource).toBe("extracted")
      expect(batch.meals[0].ingredients).toEqual(["Pâte brisée", "Lardons"])

      // Même si "Lasagnes" existe dans CLASSIC_DISH_RECIPES, aucune recette par défaut ne doit être inventée
      expect(batch.meals[1].title).toBe("Lasagnes maison")
      expect(batch.meals[1].isDefaultRecipe).toBe(false)
      expect(batch.meals[1].recipeSource).toBe("none")
      expect(batch.meals[1].ingredients).toEqual([])
      expect(batch.meals[1].detailedIngredients).toEqual([])
    })

    it("extrait une liste simple de plats sans découper les plats composés ni inventer d'ingrédients", () => {
      const text = `Haricots verts / Poisson
Lasagnes maison
Steak / Frites`

      const batch = extractRecipesFromTextLocal(text, "text")
      expect(batch.kind).toBe("list")
      expect(batch.meals.map((m) => m.title)).toEqual([
        "Haricots verts / Poisson",
        "Lasagnes maison",
        "Steak / Frites",
      ])
      for (const meal of batch.meals) {
        expect(meal.isDefaultRecipe).toBe(false)
        expect(meal.recipeSource).toBe("none")
        expect(meal.detailedIngredients).toEqual([])
      }
    })

    it("retourne une liste vide sur un texte vide ou un payload JSON vide", () => {
      expect(extractRecipesFromTextLocal("   ", "text").meals).toEqual([])
      expect(extractRecipesFromTextLocal('{"recipes":[]}', "image").meals).toEqual([])
    })
  })

  describe("formatExtractedRecipesAsText & aller-retour local", () => {
    it("effectue un aller-retour fidèle avec extractRecipesFromTextLocal", () => {
      const original = parseExtractedRecipesJson(
        JSON.stringify({
          recipes: [
            {
              title: "Tarte aux poireaux",
              ingredients: [
                { name: "Poireaux", quantity: "3" },
                { name: "Chèvre", quantity: "200g" },
              ],
            },
            {
              title: "Lasagnes maison",
              ingredients: [],
            },
          ],
        }),
        "image"
      )

      const formatted = formatExtractedRecipesAsText(original)
      expect(formatted).toBe(
        [
          "=== PLAT : Tarte aux poireaux ===",
          "Ingrédients :",
          "- 3 Poireaux",
          "- 200g Chèvre",
          "",
          "=== PLAT : Lasagnes maison ===",
          "(Aucun ingrédient renseigné)",
        ].join("\n")
      )

      const reparsed = extractRecipesFromTextLocal(formatted, "text")
      expect(reparsed.kind).toBe("list")
      expect(reparsed.meals.length).toBe(2)
      expect(reparsed.meals[0].title).toBe("Tarte aux poireaux")
      expect(reparsed.meals[0].recipeSource).toBe("extracted")
      expect(reparsed.meals[0].detailedIngredients.map((i) => ({ name: i.name, quantity: i.quantity }))).toEqual([
        { name: "Poireaux", quantity: "3" },
        { name: "Chèvre", quantity: "200g" },
      ])
      expect(reparsed.meals[1].title).toBe("Lasagnes maison")
      expect(reparsed.meals[1].recipeSource).toBe("none")
      expect(reparsed.meals[1].detailedIngredients).toEqual([])
    })
  })

  describe("extractRecipesFromTextWithFallback", () => {
    it("rejette un texte vide ou dépassant 25 000 caractères", async () => {
      await expect(extractRecipesFromTextWithFallback("   ", {})).rejects.toThrow(
        "Veuillez saisir ou coller au moins une recette."
      )
      await expect(
        extractRecipesFromTextWithFallback("a".repeat(MAX_RECIPE_TEXT_LENGTH + 1), {})
      ).rejects.toThrow("25 000 caractères")
    })

    it("utilise le fast-path local pour les blocs === PLAT : === sans appeler l'IA", async () => {
      let fetchCalls = 0
      globalThis.fetch = async () => {
        fetchCalls++
        throw new Error("Ne doit pas appeler fetch")
      }

      const text = `=== PLAT : Quiche lorraine ===
Ingrédients :
- 1 pâte brisée
- 200g lardons`

      const result = await extractRecipesFromTextWithFallback(text, {
        GEMINI_API_KEY: "AIza-test",
      })
      expect(fetchCalls).toBe(0)
      expect(result.provider).toBe("local")
      expect(result.fallbackNotice).toBeUndefined()
      expect(result.batch.meals.length).toBe(1)
      expect(result.batch.meals[0].title).toBe("Quiche lorraine")
    })

    it("utilise Cloudflare exclusivement en cas de succès sans jamais appeler Gemini", async () => {
      let cfCalls = 0
      let geminiCalls = 0

      globalThis.fetch = async (url: string | URL | Request) => {
        const urlStr = url.toString()
        if (urlStr.includes("api.cloudflare.com")) {
          cfCalls++
          return Response.json({
            success: true,
            result: {
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    role: "assistant",
                    content: JSON.stringify({
                      recipes: [
                        {
                          title: "Curry de légumes",
                          ingredients: [
                            { name: "Courgettes", quantity: "2" },
                            { name: "Lait de coco", quantity: "20cl" },
                          ],
                        },
                      ],
                    }),
                  },
                },
              ],
            },
          })
        }
        geminiCalls++
        throw new Error("Gemini ne doit pas être contacté")
      }

      const result = await extractRecipesFromTextWithFallback(
        "Faire un curry avec 2 courgettes et 20cl de lait de coco.",
        {
          CLOUDFLARE_ACCOUNT_ID: VALID_CF_ACCOUNT,
          CLOUDFLARE_API_TOKEN: "cf-token",
          GEMINI_API_KEY: "AIza-should-never-be-called",
        }
      )

      expect(cfCalls).toBe(1)
      expect(geminiCalls).toBe(0)
      expect(result.provider).toBe("cloudflare")
      expect(result.fallbackNotice).toBeUndefined()
      expect(result.batch.kind).toBe("single")
      expect(result.batch.meals[0].title).toBe("Curry de légumes")
      expect(result.batch.meals[0].ingredients).toEqual(["Courgettes", "Lait de coco"])
    })

    it("ne contacte JAMAIS Gemini si Cloudflare est incomplet ou renvoie HTTP 429/500 et bascule proprement en local", async () => {
      let fetchCalls = 0
      globalThis.fetch = async () => {
        fetchCalls++
        throw new Error("Ne doit pas appeler fetch")
      }

      const sampleText = `Tarte aux poireaux
Ingrédients :
- 3 poireaux
- 200g de chèvre`

      const incomplete = await extractRecipesFromTextWithFallback(sampleText, {
        CLOUDFLARE_ACCOUNT_ID: VALID_CF_ACCOUNT,
        GEMINI_API_KEY: "AIza-never-called",
      })
      expect(fetchCalls).toBe(0)
      expect(incomplete.provider).toBe("fallback")
      expect(incomplete.fallbackNotice).toContain("Cloudflare")
      expect(incomplete.batch.meals[0].title).toBe("Tarte aux poireaux")

      let cfCalls = 0
      let geminiCalls = 0
      globalThis.fetch = async (url: string | URL | Request) => {
        if (url.toString().includes("api.cloudflare.com")) {
          cfCalls++
          return Response.json(
            { success: false, errors: [{ message: "SECRET_UPSTREAM_DIAGNOSTIC_429" }] },
            { status: 429 }
          )
        }
        geminiCalls++
        return Response.json({ ok: true })
      }

      const failed = await extractRecipesFromTextWithFallback(sampleText, {
        CLOUDFLARE_ACCOUNT_ID: VALID_CF_ACCOUNT,
        CLOUDFLARE_API_TOKEN: "cf-token",
        GEMINI_API_KEY: "AIza-never-called",
      })
      expect(cfCalls).toBe(1)
      expect(geminiCalls).toBe(0)
      expect(failed.provider).toBe("fallback")
      expect(failed.fallbackNotice).toBeDefined()
      expect(failed.fallbackNotice).not.toContain("SECRET_UPSTREAM_DIAGNOSTIC_429")
      expect(failed.batch.meals[0].title).toBe("Tarte aux poireaux")
      expect(failed.batch.meals[0].ingredients).toEqual(["Poireaux", "Chèvre"])
    })

    it("utilise Gemini en mode JSON (responseMimeType: application/json) hors Cloudflare", async () => {
      let seenMimeType: string | undefined

      globalThis.fetch = async (url: string | URL | Request, init?: RequestInit) => {
        if (url.toString().includes("generativelanguage.googleapis.com")) {
          if (typeof init?.body === "string") {
            const payload: unknown = JSON.parse(init.body)
            if (
              typeof payload === "object" &&
              payload !== null &&
              "generationConfig" in payload &&
              typeof payload.generationConfig === "object" &&
              payload.generationConfig !== null &&
              "responseMimeType" in payload.generationConfig &&
              typeof payload.generationConfig.responseMimeType === "string"
            ) {
              seenMimeType = payload.generationConfig.responseMimeType
            }
          }
          return Response.json({
            candidates: [
              {
                finishReason: "STOP",
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        recipes: [
                          {
                            title: "Risotto aux champignons",
                            ingredients: [
                              { name: "Riz arborio", quantity: "300g" },
                              { name: "Champignons", quantity: "250g" },
                            ],
                          },
                          {
                            title: "Tiramisu",
                            ingredients: [{ name: "Mascarpone", quantity: "250g" }],
                          },
                        ],
                      }),
                    },
                  ],
                },
              },
            ],
          })
        }
        return new Response("Not found", { status: 404 })
      }

      const result = await extractRecipesFromTextWithFallback(
        "Risotto champignons (300g riz, 250g champignons) et Tiramisu (250g mascarpone)",
        { GEMINI_API_KEY: "AIza-test-key" }
      )

      expect(seenMimeType).toBe("application/json")
      expect(result.provider).toBe("gemini")
      expect(result.fallbackNotice).toBeUndefined()
      expect(result.batch.kind).toBe("list")
      expect(result.batch.meals.map((m) => m.title)).toEqual([
        "Risotto aux champignons",
        "Tiramisu",
      ])
    })

    it("bascule sur l'analyse locale avec fallbackNotice lorsqu'aucune clé IA n'est configurée", async () => {
      let fetchCalled = false
      globalThis.fetch = async () => {
        fetchCalled = true
        throw new Error("Ne doit pas appeler fetch")
      }

      const result = await extractRecipesFromTextWithFallback(
        `Quiche aux poireaux
Ingrédients :
- 3 poireaux
- 1 pâte brisée`,
        {}
      )

      expect(fetchCalled).toBe(false)
      expect(result.provider).toBe("fallback")
      expect(result.fallbackNotice).toBe(
        "Analyse locale appliquée (IA indisponible) : vérifiez les plats et ingrédients détectés."
      )
      expect(result.batch.meals.length).toBe(1)
      expect(result.batch.meals[0].title).toBe("Quiche aux poireaux")
      expect(result.batch.meals[0].ingredients).toEqual(["Poireaux", "Pâte brisée"])
    })

    it("ne fabrique aucun faux plat quand un fournisseur IA renvoie un JSON d'erreur explicite", async () => {
      globalThis.fetch = async (url: string | URL | Request) => {
        if (url.toString().includes("generativelanguage.googleapis.com")) {
          return Response.json({
            candidates: [
              {
                finishReason: "STOP",
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        recipes: [],
                        error: "Aucune recette présente dans ce texte.",
                      }),
                    },
                  ],
                },
              },
            ],
          })
        }
        return new Response("Not found", { status: 404 })
      }

      const result = await extractRecipesFromTextWithFallback(
        "Ceci est une note sans rapport avec la cuisine.",
        { GEMINI_API_KEY: "AIza-test-key" }
      )
      expect(result.provider).toBe("gemini")
      expect(result.batch.meals).toEqual([])
    })

    it("ne synthétise aucun faux plat sur un texte de refus IA même sans clé IA", async () => {
      const result = await extractRecipesFromTextWithFallback(
        "Désolé, je ne peux pas lire cette image car elle est trop floue.",
        {}
      )
      expect(result.batch.meals).toEqual([])
    })
  })
})
