import { describe, it, expect, beforeEach, afterEach } from "bun:test"
import { extractRecipeFromImageAction, transcribeImageBuffer } from "@/lib/actions/ai"
import { parsePlanningToWeekSlots } from "@/lib/ai/recipe-extractor"
import { RECIPE_VISION_PROMPT } from "@/lib/ai/recipe-ai-extractor"
import {
  PLANNING_OR_LIST_VISION_PROMPT,
  isAiErrorOrRefusalLine,
  isAiErrorOrRefusalText,
  parsePlanningOrListVisionResponse,
} from "@/lib/ai/error-guard"

describe("Extraction d'images de planning repas (AI Vision)", () => {
  const originalEnv = { ...process.env }
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    process.env = { ...originalEnv }
    delete process.env.GEMINI_API_KEY
    delete process.env.OPENAI_API_KEY
    delete process.env.GLM_API_KEY
    delete process.env.ZHIPU_API_KEY
    delete process.env.ZAI_API_KEY
    delete process.env.CLOUDFLARE_API_TOKEN
    delete process.env.CLOUDFLARE_ACCOUNT_ID
  })

  afterEach(() => {
    process.env = { ...originalEnv }
    globalThis.fetch = originalFetch
  })

  it("rejette si aucun fichier image n'est fourni", async () => {
    const formData = new FormData()
    expect(extractRecipeFromImageAction(formData)).rejects.toThrow(
      "Veuillez sélectionner ou prendre une photo de recette."
    )
  })

  it("rejette si l'image dépasse la limite de taille", async () => {
    const formData = new FormData()
    const largeBlob = new Blob([new Uint8Array(13 * 1024 * 1024)], { type: "image/jpeg" })
    const largeFile = new File([largeBlob], "huge.jpg", { type: "image/jpeg" })
    formData.append("image", largeFile)

    expect(extractRecipeFromImageAction(formData)).rejects.toThrow(
      "L'image est trop volumineuse"
    )
  })

  it("signale immédiatement l'absence de clé Vision sans bloquer le serveur", async () => {
    delete process.env.GEMINI_API_KEY
    delete process.env.OPENAI_API_KEY
    delete process.env.GLM_API_KEY
    delete process.env.ZHIPU_API_KEY
    delete process.env.ZAI_API_KEY

    const fakeImage = new File([new Uint8Array([1, 2, 3])], "test.jpg", {
      type: "image/jpeg",
    })
    const formData = new FormData()
    formData.append("image", fakeImage)
    const res = await extractRecipeFromImageAction(formData)
    expect(res.noVisionKey).toBe(true)
  })

  it("accepte une clé personnalisée passée dans le formulaire", async () => {
    delete process.env.GEMINI_API_KEY
    delete process.env.OPENAI_API_KEY
    delete process.env.GLM_API_KEY

    globalThis.fetch = async (url: string | URL | Request) => {
      const urlStr = url.toString()
      if (urlStr.includes("googleapis.com")) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                finishReason: "STOP",
                content: {
                  parts: [{ text: "Lundi midi : Tarte aux poireaux\nLundi soir : Soupe de légumes" }],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
      return new Response("Not found", { status: 404 })
    }

    const fakeImage = new File([new Uint8Array([1, 2, 3])], "test.jpg", {
      type: "image/jpeg",
    })
    const formData = new FormData()
    formData.append("image", fakeImage)
    formData.append("customApiKey", "AIzaSyTestCustomGeminiKey")

    const result = await extractRecipeFromImageAction(formData)
    expect(result.transcribedText).toContain("Lundi midi : Tarte aux poireaux")
    expect(result.result.meals[0].title).toBe("Tarte aux poireaux")
  })

  it("extrait un planning complet via GLM Vision (Zhipu)", async () => {
    process.env.GLM_API_KEY = "test-glm-key"
    delete process.env.GEMINI_API_KEY
    delete process.env.OPENAI_API_KEY

    const fakePlanningResponse = `Lundi midi : Courgette viande hachée pâtes
Lundi soir : Poisson à la bordelaise fondue de poireaux
Mardi midi : Pâtes au jambon poireaux
Mardi soir : Steak haricots pâtes
Mercredi midi : Œufs coque champignons
Mercredi soir : Tarte thon tomate
Jeudi midi : Tarte thon tomate
Jeudi soir : Pizza - resto
Vendredi midi : Poulet tian provençal
Vendredi soir : Poulet tian provençal
Samedi midi : Pique-nique
Samedi soir : Omelette pommes de terre
Dimanche midi : Pique-nique
Dimanche soir : Saumon riz épinards

=== PLAT : Courgette viande hachée pâtes ===
Ingrédients :
- 2 courgettes
- 400g viande hachée
- 300g pâtes

=== PLAT : Tarte thon tomate ===
Ingrédients :
- 1 pâte brisée
- 2 boîtes de thon
- 3 tomates`

    globalThis.fetch = async (url: string | URL | Request) => {
      const urlStr = url.toString()
      if (urlStr.includes("bigmodel.cn")) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: fakePlanningResponse,
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
      return new Response("Not found", { status: 404 })
    }

    const fakeImage = new File([new Uint8Array([1, 2, 3, 4])], "planning.jpg", {
      type: "image/jpeg",
    })
    const formData = new FormData()
    formData.append("image", fakeImage)

    const result = await extractRecipeFromImageAction(formData)
    expect(result.transcribedText).toContain("Lundi midi : Courgette")
    expect(result.result.kind).toBe("list")
    expect(result.result.meals.length >= 10).toBe(true)

    // Vérifie que les créneaux de semaine sont découpés avec succès
    const slots = parsePlanningToWeekSlots(result.transcribedText, "2026-10-26")
    expect(slots.length).toBe(14)
    expect(slots[0].mealName).toBe("Courgette viande hachée pâtes")
    expect(slots[0].kind).toBe("dejeuner")
    expect(slots[1].mealName).toBe("Poisson à la bordelaise fondue de poireaux")
    expect(slots[1].kind).toBe("diner")
  })

  it("extrait un planning complet via Gemini Vision", async () => {
    process.env.GEMINI_API_KEY = "test-gemini-key"
    delete process.env.OPENAI_API_KEY
    delete process.env.GLM_API_KEY

    const fakeGeminiResponse = `• **Lundi** midi : Salade verte | soir : Lasagnes
• **Mardi** midi : Steak frites | soir : Soupe de légumes`

    globalThis.fetch = async (url: string | URL | Request) => {
      const urlStr = url.toString()
      if (urlStr.includes("googleapis.com")) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                finishReason: "STOP",
                content: {
                  parts: [{ text: fakeGeminiResponse }],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
      return new Response("Not found", { status: 404 })
    }

    const fakeImage = new File([new Uint8Array([1, 2, 3, 4])], "planning.jpg", {
      type: "image/jpeg",
    })
    const formData = new FormData()
    formData.append("image", fakeImage)

    const result = await extractRecipeFromImageAction(formData)
    expect(result.transcribedText).toContain("Lundi")
    const slots = parsePlanningToWeekSlots(result.transcribedText, "2026-10-26")
    expect(slots.length).toBe(4)
    expect(slots[0].mealName).toBe("Salade verte")
    expect(slots[0].kind).toBe("dejeuner")
    expect(slots[1].mealName).toBe("Lasagnes")
    expect(slots[1].kind).toBe("diner")
  })

  it("extrait un planning complet via OpenAI Vision", async () => {
    process.env.OPENAI_API_KEY = "test-openai-key"
    delete process.env.GEMINI_API_KEY
    delete process.env.GLM_API_KEY

    const fakeOpenAiResponse = `Lundi midi : Poulet basquaise
Lundi soir : Omelette aux champignons`

    globalThis.fetch = async (url: string | URL | Request) => {
      const urlStr = url.toString()
      if (urlStr.includes("api.openai.com")) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: fakeOpenAiResponse,
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      }
      return new Response("Not found", { status: 404 })
    }

    const fakeImage = new File([new Uint8Array([1, 2, 3, 4])], "planning.jpg", {
      type: "image/jpeg",
    })
    const formData = new FormData()
    formData.append("image", fakeImage)

    const result = await extractRecipeFromImageAction(formData)
    expect(result.transcribedText).toContain("Poulet basquaise")
    const slots = parsePlanningToWeekSlots(result.transcribedText, "2026-10-26")
    expect(slots.length).toBe(2)
    expect(slots[0].mealName).toBe("Poulet basquaise")
    expect(slots[0].kind).toBe("dejeuner")
    expect(slots[1].mealName).toBe("Omelette aux champignons")
    expect(slots[1].kind).toBe("diner")
    expect(result.result.kind).toBe("list")
    expect(result.result.meals.length).toBe(2)
    expect(result.result.meals[0].isDefaultRecipe).toBe(true)
  })

  it("ignore la réflexion et assemble toute la transcription finale", async () => {
    process.env.GEMINI_API_KEY = "test-gemini-key"
    globalThis.fetch = async () => Response.json({
      candidates: [{
        finishReason: "STOP",
        content: { parts: [
          { thought: true, text: "Let's look at the sequence..." },
          { text: "Samedi midi : Haricots verts / Poisson\n" },
          { text: "Samedi soir : Panini\nDimanche midi : Steak / Patates" },
        ] },
      }],
    })
    const formData = new FormData()
    formData.append("image", new File(["image"], "planning.png", { type: "image/png" }))
    const result = await extractRecipeFromImageAction(formData)
    expect(result.transcribedText).toBe(
      "Samedi midi : Haricots verts / Poisson\nSamedi soir : Panini\nDimanche midi : Steak / Patates"
    )
    expect(result.result.meals.map((meal) => meal.title)).toEqual([
      "Haricots verts / Poisson", "Panini", "Steak / Patates",
    ])
  })

  it("refuse une réponse coupée au lieu d'importer trois repas comme un succès", async () => {
    process.env.GEMINI_API_KEY = "test-gemini-key"
    globalThis.fetch = async () => Response.json({
      candidates: [{
        finishReason: "MAX_TOKENS",
        content: { parts: [{ text: "Samedi midi : Poisson\nSamedi soir : Panini\nDimanche" }] },
      }],
    })
    const formData = new FormData()
    formData.append("image", new File(["image"], "planning.png", { type: "image/png" }))
    await expect(extractRecipeFromImageAction(formData)).rejects.toThrow("incomplète")
  })

  for (const status of [404, 429, 503]) {
    it(`utilise l'autre modèle après un HTTP ${status} sans perdre les repas`, async () => {
      process.env.GEMINI_API_KEY = "test-gemini-key"
      let attempts = 0
      globalThis.fetch = async () => {
        attempts++
        if (attempts === 1) return Response.json({ error: "Provider unavailable" }, { status })
        return Response.json({
          candidates: [{
            finishReason: "STOP",
            content: { parts: [{ text: "Samedi midi : Haricots verts / Poisson\nSamedi soir : Panini" }] },
          }],
        })
      }
      const formData = new FormData()
      formData.append("image", new File(["image"], "planning.png", { type: "image/png" }))
      const result = await extractRecipeFromImageAction(formData)
      expect(parsePlanningToWeekSlots(result.transcribedText, "2026-10-31")).toEqual([
        { date: "2026-10-31", kind: "dejeuner", mealName: "Haricots verts / Poisson" },
        { date: "2026-10-31", kind: "diner", mealName: "Panini" },
      ])
      expect(attempts).toBe(2)
    })
  }

  it("explique l'épuisement des quotas sans exposer la réponse brute Google", async () => {
    process.env.GEMINI_API_KEY = "test-gemini-key"
    globalThis.fetch = async () => Response.json(
      { error: { message: "Private provider diagnostics", status: "RESOURCE_EXHAUSTED" } },
      { status: 429 }
    )
    const formData = new FormData()
    formData.append("image", new File(["image"], "planning.png", { type: "image/png" }))
    try {
      await extractRecipeFromImageAction(formData)
      throw new Error("Le quota épuisé aurait dû interrompre l'import")
    } catch (error) {
      if (!(error instanceof Error)) throw error
      expect(error.message).toContain("Quota IA")
      expect(error.message).not.toContain("Private provider diagnostics")
    }
  })

  it("ne répète pas une requête refusée pour autorisation", async () => {
    process.env.GEMINI_API_KEY = "test-gemini-key"
    let attempts = 0
    globalThis.fetch = async () => {
      attempts++
      return Response.json({ error: "Forbidden" }, { status: 403 })
    }
    const formData = new FormData()
    formData.append("image", new File(["image"], "planning.png", { type: "image/png" }))
    await expect(extractRecipeFromImageAction(formData)).rejects.toThrow("Google refuse la clé Gemini")
    expect(attempts).toBe(1)
  })

  it("n'utilise pas Gemini si la configuration Cloudflare est incomplète", async () => {
    process.env.CLOUDFLARE_ACCOUNT_ID = "a".repeat(32)
    process.env.GEMINI_API_KEY = "test-gemini-key"
    let attempts = 0
    globalThis.fetch = async () => {
      attempts++
      throw new Error("Aucun fournisseur ne devrait être contacté")
    }
    const formData = new FormData()
    formData.append("image", new File(["image"], "planning.png", { type: "image/png" }))
    await expect(extractRecipeFromImageAction(formData)).rejects.toThrow("Configuration Cloudflare incomplète")
    expect(attempts).toBe(0)
  })

  it("ne bascule pas vers Gemini quand le quota Cloudflare est atteint", async () => {
    process.env.CLOUDFLARE_ACCOUNT_ID = "a".repeat(32)
    process.env.CLOUDFLARE_API_TOKEN = "test-cloudflare-token"
    process.env.GEMINI_API_KEY = "test-gemini-key"
    let cloudflareAttempts = 0
    let geminiAttempts = 0
    globalThis.fetch = async (url: string | URL | Request) => {
      if (url.toString().includes("api.cloudflare.com")) {
        cloudflareAttempts++
        return Response.json({ success: false, errors: [{ code: 3040, message: "Quota" }] }, { status: 429 })
      }
      geminiAttempts++
      return Response.json({
        candidates: [{ finishReason: "STOP", content: { parts: [{ text: "Lundi soir : Pizza" }] } }],
      })
    }
    const formData = new FormData()
    formData.append("image", new File(["image"], "planning.png", { type: "image/png" }))
    await expect(extractRecipeFromImageAction(formData)).rejects.toThrow(/quota/i)
    expect(cloudflareAttempts).toBe(1)
    expect(geminiAttempts).toBe(0)
  })

  it("transmet le prompt recette et responseMimeType application/json à Gemini via transcribeImageBuffer", async () => {
    process.env.GEMINI_API_KEY = "test-gemini-key"
    let sentPrompt: string | undefined
    let sentMimeType: string | undefined

    globalThis.fetch = async (url: string | URL | Request, init?: RequestInit) => {
      if (url.toString().includes("generativelanguage.googleapis.com") && typeof init?.body === "string") {
        const payload: unknown = JSON.parse(init.body)
        if (typeof payload === "object" && payload !== null) {
          if (
            "generationConfig" in payload &&
            typeof payload.generationConfig === "object" &&
            payload.generationConfig !== null &&
            "responseMimeType" in payload.generationConfig &&
            typeof payload.generationConfig.responseMimeType === "string"
          ) {
            sentMimeType = payload.generationConfig.responseMimeType
          }
          if ("contents" in payload && Array.isArray(payload.contents)) {
            const firstContent: unknown = payload.contents[0]
            if (
              typeof firstContent === "object" &&
              firstContent !== null &&
              "parts" in firstContent &&
              Array.isArray(firstContent.parts)
            ) {
              for (const part of firstContent.parts) {
                if (
                  typeof part === "object" &&
                  part !== null &&
                  "text" in part &&
                  typeof part.text === "string"
                ) {
                  sentPrompt = part.text
                }
              }
            }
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
                          title: "Crêpes",
                          ingredients: [{ name: "Farine", quantity: "250g" }],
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

    const raw = await transcribeImageBuffer(
      Buffer.from("fake-image"),
      "image/jpeg",
      undefined,
      {
        prompt: RECIPE_VISION_PROMPT,
        jsonMode: true,
        maxTokens: 3500,
      }
    )

    expect(sentPrompt).toBe(RECIPE_VISION_PROMPT)
    expect(sentMimeType).toBe("application/json")
    expect(raw).toContain("Crêpes")
  })

  it("rejette une réponse d'excuse ou de refus IA dans extractRecipeFromImageAction sans créer de faux repas", async () => {
    process.env.GEMINI_API_KEY = "test-gemini-key"
    globalThis.fetch = async () =>
      Response.json({
        candidates: [
          {
            finishReason: "STOP",
            content: {
              parts: [
                {
                  text: "Désolé, je ne peux pas lire ce planning car l'image est trop floue et ne contient aucun repas lisible.",
                },
              ],
            },
          },
        ],
      })

    const formData = new FormData()
    formData.append("image", new File(["blurry"], "blurry.jpg", { type: "image/jpeg" }))

    await expect(extractRecipeFromImageAction(formData)).rejects.toThrow(/Aucun repas/i)
  })

  it("rejette une réponse vision ne contenant que des cases non renseignées", async () => {
    process.env.GEMINI_API_KEY = "test-gemini-key"
    globalThis.fetch = async () =>
      Response.json({
        candidates: [
          {
            finishReason: "STOP",
            content: {
              parts: [
                {
                  text: "Lundi midi : non renseigné\nLundi soir : non renseigné",
                },
              ],
            },
          },
        ],
      })

    const formData = new FormData()
    formData.append("image", new File(["blank"], "blank.jpg", { type: "image/jpeg" }))

    await expect(extractRecipeFromImageAction(formData)).rejects.toThrow(/Aucun plat/i)
  })
})

describe("Garde d'erreurs IA et prompt vision Planning & Liste (error-guard)", () => {
  it("expose un prompt JSON strict gérant planning, liste de plats et image illisible", () => {
    expect(PLANNING_OR_LIST_VISION_PROMPT).toContain('"kind"')
    expect(PLANNING_OR_LIST_VISION_PROMPT).toContain('"planning"')
    expect(PLANNING_OR_LIST_VISION_PROMPT).toContain('"list"')
    expect(PLANNING_OR_LIST_VISION_PROMPT).toContain('"unreadable"')
    expect(PLANNING_OR_LIST_VISION_PROMPT).toContain('"lines"')
    expect(PLANNING_OR_LIST_VISION_PROMPT).toContain('"dishes"')
    expect(PLANNING_OR_LIST_VISION_PROMPT).toContain('"error"')
  })

  it("détecte les refus, excuses et messages d'erreur IA en français et en anglais", () => {
    const errorTexts = [
      "Désolé, je ne peux pas lire cette image.",
      "Je ne parviens pas à déchiffrer l'écriture manuscrite.",
      "Impossible d'analyser cette photo.",
      "Impossible de reconnaître les plats sur cette photo.",
      "Cette image ne contient aucun repas ni planning.",
      "L'image est trop floue pour être lue.",
      "Aucun repas n'a été détecté.",
      "Quota IA dépassé, veuillez réessayer demain.",
      "Erreur technique lors de l'analyse HTTP 503.",
      "Le service IA est temporairement indisponible.",
      "Veuillez vérifier votre clé API.",
      "I'm sorry, I cannot read this image.",
      "I am sorry, I can't extract any meals from this photo.",
      "Unable to analyze the image because it is too blurry.",
      "No meals found in the picture.",
      "Rate limit exceeded (HTTP 429).",
    ]

    for (const sample of errorTexts) {
      expect(isAiErrorOrRefusalText(sample)).toBe(true)
      expect(isAiErrorOrRefusalLine(sample)).toBe(true)
    }

    const lineOnlyHints = [
      "Utilisez l'onglet Texte pour saisir vos plats.",
      "Vérifiez votre clé API dans les paramètres.",
      "Réessayez plus tard.",
      "Erreur 502",
    ]
    for (const sample of lineOnlyHints) {
      expect(isAiErrorOrRefusalLine(sample)).toBe(true)
    }
  })

  it("ne déclenche aucun faux positif sur des noms de plats ou plannings français normaux", () => {
    const validSamples = [
      "Lundi midi : Salade verte",
      "Samedi midi : Haricots verts / Poisson",
      "Samedi soir : non renseigné",
      "Vendredi soir : *(non renseigné)*",
      "Filet de sole meunière",
      "Poulet rôti et haricots verts",
      "Corne de boeuf / Tartiflette",
      "Bouchées à la reine",
      "Reste de lasagnes",
      "Pique-nique",
      "Restaurant",
      "Pâtes puttanesca",
      "Oeufs coque champignons",
      "=== PLAT : Lasagnes maison ===\n(Aucun ingrédient renseigné)",
    ]

    for (const sample of validSamples) {
      expect(isAiErrorOrRefusalText(sample)).toBe(false)
      expect(isAiErrorOrRefusalLine(sample)).toBe(false)
    }
  })

  it("parse une réponse vision JSON de type planning et filtre les lignes parasites", () => {
    const raw = [
      "```json",
      JSON.stringify({
        kind: "planning",
        error: null,
        lines: [
          "Lundi midi : Poulet rôti",
          "Lundi soir : Soupe de légumes",
          "Impossible de lire le mardi midi",
        ],
        dishes: [],
      }),
      "```",
    ].join("\n")

    expect(parsePlanningOrListVisionResponse(raw)).toEqual({
      ok: true,
      kind: "planning",
      lines: ["Lundi midi : Poulet rôti", "Lundi soir : Soupe de légumes"],
    })
  })

  it("parse une réponse vision JSON de type list (liste simple de plats sans jours ni ingrédients)", () => {
    const raw = JSON.stringify({
      kind: "list",
      error: null,
      lines: [],
      dishes: ["Couscous", "Tartiflette", "Salade César", "Ramen"],
    })

    expect(parsePlanningOrListVisionResponse(raw)).toEqual({
      ok: true,
      kind: "list",
      dishes: ["Couscous", "Tartiflette", "Salade César", "Ramen"],
    })
  })

  it("rejette proprement une réponse JSON unreadable avec son message d'erreur", () => {
    const withError = JSON.stringify({
      kind: "unreadable",
      error: "La photo est trop sombre et floue.",
      lines: [],
      dishes: [],
    })
    expect(parsePlanningOrListVisionResponse(withError)).toEqual({
      ok: false,
      error: "La photo est trop sombre et floue.",
    })

    const withoutError = JSON.stringify({
      kind: "unreadable",
      error: null,
      lines: [],
      dishes: [],
    })
    const res = parsePlanningOrListVisionResponse(withoutError)
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.error).toContain("Aucun planning")
    }
  })

  it("rejette un JSON dont tous les éléments sont des phrases de refus", () => {
    const poisoned = JSON.stringify({
      kind: "list",
      error: null,
      lines: [],
      dishes: [
        "Désolé, je ne peux pas lire cette image.",
        "Utilisez l'onglet Texte.",
      ],
    })
    const res = parsePlanningOrListVisionResponse(poisoned)
    expect(res.ok).toBe(false)
  })

  it("accepte du texte brut culinaire hors JSON et rejette les refus IA hors JSON", () => {
    expect(
      parsePlanningOrListVisionResponse("Lundi midi : Quiche lorraine\nLundi soir : Salade verte")
    ).toEqual({
      ok: true,
      kind: "raw",
      text: "Lundi midi : Quiche lorraine\nLundi soir : Salade verte",
    })

    const frRefusal = parsePlanningOrListVisionResponse(
      "Désolé, cette image ne contient aucun repas lisible."
    )
    expect(frRefusal.ok).toBe(false)

    const enRefusal = parsePlanningOrListVisionResponse(
      "I'm sorry, I cannot read any meals or recipes from this photo."
    )
    expect(enRefusal.ok).toBe(false)
  })
})
