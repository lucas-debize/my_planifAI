import { describe, expect, it, afterEach } from "bun:test"
import {
  buildRecipePrompt,
  parseGeneratedRecipesJson,
  generateBasicRecipesWithFallback,
} from "@/lib/ai/recipe-generator"

const VALID_CF_ACCOUNT = "0123456789abcdef0123456789abcdef"

describe("Génération de recettes basiques (recipe-generator)", () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  describe("buildRecipePrompt", () => {
    it("impose 1 à 7 ingrédients pour tout plat ou aliment simple et réserve [] aux libellés non-alimentaires", () => {
      const prompt = buildRecipePrompt(["Haricots verts", "Pâtes", "Steak", "Restaurant"])
      expect(prompt).toContain("1 à 7 ingrédients")
      expect(prompt).toContain("Haricots verts")
      expect(prompt).toContain("Pâtes")
      expect(prompt).toContain("Steak")
      expect(prompt).toContain('"ingredients": []')
      expect(prompt).toContain("Restaurant")
      expect(prompt).toContain("Reste")
      expect(prompt).toContain("Pique-nique")
      expect(prompt).toContain("Invité")
    })
  })

  describe("parseGeneratedRecipesJson", () => {
    it("extrait le JSON entouré de balises markdown, normalise, déduplique et plafonne à 10 ingrédients", () => {
      const raw = [
        "Voici les recettes :",
        "```json",
        JSON.stringify({
          recipes: [
            {
              dish: "Pate partanesque",
              ingredients: [
                { name: "400g de spaghetti", quantity: "400g" },
                { name: "Spaghetti", quantity: "200g" },
                { name: "Tomates concassées", quantity: "400g" },
                { name: "Olives noires", quantity: "80g" },
                { name: "Câpres", quantity: "2 c. à soupe" },
                { name: "Anchois", quantity: "6 filets" },
                { name: "Ail", quantity: "2 gousses" },
                { name: "Huile d'olive", quantity: "2 c. à soupe" },
                { name: "Persil", quantity: "1 bouquet" },
                { name: "Piment", quantity: "1 pincée" },
                { name: "Sel", quantity: "1 pincée" },
                { name: "Poivre", quantity: "1 pincée" },
              ],
            },
            {
              dish: "tartiflette",
              ingredients: [
                { name: "Pommes de terre", quantity: "800g" },
                { name: "Reblochon", quantity: "1" },
                { name: "x", quantity: "1" },
                { name: "A".repeat(90), quantity: "10g" },
                { name: "Lardons", quantity: "Q".repeat(50) },
              ],
            },
            {
              dish: "Plat non demandé",
              ingredients: [{ name: "Beurre", quantity: "50g" }],
            },
          ],
        }),
        "```",
      ].join("\n")

      const parsed = parseGeneratedRecipesJson(raw, ["Pate partanesque", "Tartiflette"])
      expect(parsed.size).toBe(2)

      const puttanesca = parsed.get("Pate partanesque")
      expect(puttanesca).toBeDefined()
      expect(puttanesca?.length).toBe(10)
      expect(puttanesca?.[0]).toEqual({
        name: "Spaghetti",
        quantity: "400g",
        raw: "400g Spaghetti",
      })

      const tartiflette = parsed.get("Tartiflette")
      expect(tartiflette).toBeDefined()
      expect(tartiflette?.map((i) => i.name)).toEqual([
        "Pommes de terre",
        "Reblochon",
        "Lardons",
      ])
      expect(tartiflette?.[2].quantity).toBeUndefined()
      expect(tartiflette?.[2].raw).toBe("Lardons")
    })

    it("retourne une Map vide pour du JSON invalide ou incomplet", () => {
      expect(parseGeneratedRecipesJson("{invalid json", ["Pizza"]).size).toBe(0)
      expect(parseGeneratedRecipesJson("aucun json ici", ["Pizza"]).size).toBe(0)
      expect(parseGeneratedRecipesJson(JSON.stringify({ wrong: [] }), ["Pizza"]).size).toBe(0)
    })
  })

  describe("generateBasicRecipesWithFallback", () => {
    it("utilise Cloudflare exclusivement et complète les plats manquants via le dictionnaire local", async () => {
      let cloudflareCalls = 0
      let geminiCalls = 0

      globalThis.fetch = async (url: string | URL | Request) => {
        const urlStr = url.toString()
        if (urlStr.includes("api.cloudflare.com")) {
          cloudflareCalls++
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
                          dish: "Wok exotique",
                          ingredients: [
                            { name: "Nouilles de riz", quantity: "300g" },
                            { name: "Crevettes", quantity: "400g" },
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
        throw new Error("Gemini ne doit pas être appelé")
      }

      const result = await generateBasicRecipesWithFallback(
        ["Wok exotique", "Lasagnes", "Plat mystère inconnu"],
        {
          CLOUDFLARE_ACCOUNT_ID: VALID_CF_ACCOUNT,
          CLOUDFLARE_API_TOKEN: "cf-test-token",
          GEMINI_API_KEY: "AIza-should-not-be-used",
        }
      )

      expect(cloudflareCalls).toBe(1)
      expect(geminiCalls).toBe(0)
      expect(result.provider).toBe("cloudflare")
      expect(result.recipes["Wok exotique"].recipeSource).toBe("ai")
      expect(result.recipes["Wok exotique"].ingredients.map((i) => i.name)).toEqual([
        "Nouilles de riz",
        "Crevettes",
      ])
      expect(result.recipes["Lasagnes"].recipeSource).toBe("default")
      expect(result.recipes["Lasagnes"].ingredients.length).toBeGreaterThan(0)
      expect(result.recipes["Plat mystère inconnu"].recipeSource).toBe("none")
      expect(result.recipes["Plat mystère inconnu"].ingredients).toEqual([])
    })

    it("ne bascule JAMAIS vers Gemini si Cloudflare est incomplet ou en erreur", async () => {
      let fetchCalls = 0
      globalThis.fetch = async () => {
        fetchCalls++
        return Response.json({ success: false }, { status: 429 })
      }

      const incomplete = await generateBasicRecipesWithFallback(["Lasagnes"], {
        CLOUDFLARE_ACCOUNT_ID: VALID_CF_ACCOUNT,
        GEMINI_API_KEY: "AIza-should-not-be-used",
      })
      expect(fetchCalls).toBe(0)
      expect(incomplete.provider).toBe("fallback")
      expect(incomplete.fallbackReason).toContain("Configuration Cloudflare incomplète")
      expect(incomplete.recipes["Lasagnes"].recipeSource).toBe("default")

      let geminiCalls = 0
      let cfCalls = 0
      globalThis.fetch = async (url: string | URL | Request) => {
        if (url.toString().includes("api.cloudflare.com")) {
          cfCalls++
          return Response.json({ success: false }, { status: 429 })
        }
        geminiCalls++
        return Response.json({ ok: true })
      }

      const failed = await generateBasicRecipesWithFallback(["Lasagnes", "Wok exotique"], {
        CLOUDFLARE_ACCOUNT_ID: VALID_CF_ACCOUNT,
        CLOUDFLARE_API_TOKEN: "cf-test-token",
        GEMINI_API_KEY: "AIza-should-not-be-used",
      })
      expect(cfCalls).toBe(1)
      expect(geminiCalls).toBe(0)
      expect(failed.provider).toBe("fallback")
      expect(failed.fallbackReason).toBeDefined()
      expect(failed.recipes["Lasagnes"].recipeSource).toBe("default")
      expect(failed.recipes["Wok exotique"].recipeSource).toBe("none")
    })

    it("utilise Gemini en mode JSON (responseMimeType: application/json) quand Cloudflare n'est pas configuré", async () => {
      let seenMimeType: string | undefined

      globalThis.fetch = async (url: string | URL | Request, init?: RequestInit) => {
        const urlStr = url.toString()
        if (urlStr.includes("generativelanguage.googleapis.com")) {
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
                            dish: "Corne de boeuf",
                            ingredients: [
                              { name: "Boeuf", quantity: "500g" },
                              { name: "Oignon", quantity: "1" },
                            ],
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

      const result = await generateBasicRecipesWithFallback(["Corne de boeuf"], {
        GEMINI_API_KEY: "AIza-test-key",
      })

      expect(seenMimeType).toBe("application/json")
      expect(result.provider).toBe("gemini")
      expect(result.recipes["Corne de boeuf"].recipeSource).toBe("ai")
      expect(result.recipes["Corne de boeuf"].ingredients.length).toBe(2)
    })

    it("bascule gracieusement sur le dictionnaire local sans clé IA configurée", async () => {
      let fetchCalled = false
      globalThis.fetch = async () => {
        fetchCalled = true
        throw new Error("Ne doit pas appeler fetch")
      }

      const result = await generateBasicRecipesWithFallback(
        ["Tartiflette", "tartiflette", "  ", "Wok exotique"],
        {}
      )

      expect(fetchCalled).toBe(false)
      expect(result.provider).toBe("fallback")
      expect(result.fallbackReason).toBeDefined()
      expect(Object.keys(result.recipes)).toEqual(["Tartiflette", "Wok exotique"])
      expect(result.recipes["Tartiflette"].recipeSource).toBe("default")
      expect(result.recipes["Tartiflette"].ingredients.length).toBeGreaterThan(0)
      expect(result.recipes["Wok exotique"].recipeSource).toBe("none")
      expect(result.recipes["Wok exotique"].ingredients).toEqual([])
    })
  })
})
