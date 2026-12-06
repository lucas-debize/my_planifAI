"use client"

import { useRef, useState, useTransition } from "react"
import {
  Camera,
  Image as ImageIcon,
  Layers,
  Loader2,
  Sparkles,
  TextQuote,
  Trash2,
} from "lucide-react"
import { toast } from "sonner"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { ImportReviewPanel } from "@/components/import-review-panel"
import {
  extractRecipeAction,
  generateBasicRecipesAction,
} from "@/lib/actions/ai"
import { scanImageClient } from "@/lib/ai/client-scan"
import {
  extractMealsFromText,
  type ExtractedRecipe,
} from "@/lib/ai/recipe-extractor"
import type { GeneratedDishRecipe } from "@/lib/ai/recipe-generator"
import {
  createReviewDraftItems,
  type ReviewDraftItem,
  type ReviewRecipeInput,
} from "@/lib/domain/import-review"
import type { MealWithIngredients } from "@/lib/domain/meals"
import { actionErrorMessage } from "@/lib/errors"
import { normalizeName } from "@/lib/ingredients"
import { optimizeImageForOcr } from "@/lib/images/optimize"
import { cn } from "@/lib/utils"

function findGeneratedRecipe(
  recipes: Record<string, GeneratedDishRecipe>,
  title: string
): GeneratedDishRecipe | undefined {
  if (title in recipes) return recipes[title]
  const trimmed = title.trim()
  if (trimmed in recipes) return recipes[trimmed]
  const norm = normalizeName(trimmed)
  if (!norm) return undefined
  for (const [key, value] of Object.entries(recipes)) {
    if (normalizeName(key) === norm || normalizeName(value.dish) === norm) {
      return value
    }
  }
  return undefined
}

async function enrichMealsWithBasicRecipes(
  meals: readonly ExtractedRecipe[]
): Promise<{
  items: ReviewDraftItem[]
  fallbackNotice: string | null
}> {
  const dishTitles: string[] = []
  const seenNormalized = new Set<string>()

  for (const meal of meals) {
    if (meal.recipeSource === "extracted") continue
    const title = meal.title.trim()
    if (!title) continue
    const norm = normalizeName(title)
    if (norm && seenNormalized.has(norm)) continue
    if (norm) seenNormalized.add(norm)
    dishTitles.push(title)
  }

  let recipesMap: Record<string, GeneratedDishRecipe> = {}
  let fallbackNotice: string | null = null

  if (dishTitles.length > 0) {
    try {
      const res = await generateBasicRecipesAction(dishTitles)
      recipesMap = res.recipes
      if (res.provider === "fallback") {
        fallbackNotice =
          "L'IA est temporairement indisponible : des recettes basiques locales ont été appliquées. Vous pouvez les modifier ou les régénérer plat par plat."
      }
    } catch {
      fallbackNotice =
        "Impossible de joindre l'IA pour générer les recettes basiques : les recettes locales par défaut ont été conservées."
    }
  }

  const inputs: ReviewRecipeInput[] = meals.map((meal) => {
    if (meal.recipeSource === "extracted") {
      return {
        title: meal.title,
        detailedIngredients: meal.detailedIngredients,
        recipeSource: "extracted",
        sourceGroupId: meal.sourceGroupId,
        sourceGroupLabel: meal.sourceGroupLabel,
        occurrences: meal.occurrences,
      }
    }

    const generated = findGeneratedRecipe(recipesMap, meal.title)
    if (generated && generated.ingredients.length > 0) {
      return {
        title: meal.title,
        detailedIngredients: generated.ingredients,
        recipeSource: generated.recipeSource,
        sourceGroupId: meal.sourceGroupId,
        sourceGroupLabel: meal.sourceGroupLabel,
        occurrences: meal.occurrences,
      }
    }

    return {
      title: meal.title,
      detailedIngredients: meal.detailedIngredients,
      isDefaultRecipe: meal.isDefaultRecipe,
      recipeSource: meal.recipeSource,
      sourceGroupId: meal.sourceGroupId,
      sourceGroupLabel: meal.sourceGroupLabel,
      occurrences: meal.occurrences,
    }
  })

  return {
    items: createReviewDraftItems(inputs),
    fallbackNotice,
  }
}

export function MagicRecipeDialog({
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  onBatchImported,
  existingMeals = [],
  trigger,
}: {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  onBatchImported?: (meals: MealWithIngredients[]) => void
  existingMeals?: MealWithIngredients[]
  trigger?: React.ReactNode
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const isControlled = controlledOpen !== undefined
  const open = isControlled ? controlledOpen : uncontrolledOpen
  const setOpen = (next: boolean) => {
    if (!isControlled) setUncontrolledOpen(next)
    controlledOnOpenChange?.(next)
  }

  const [tab, setTab] = useState<"photo" | "text">("photo")
  const [textContent, setTextContent] = useState("")
  const [photoFile, setPhotoFile] = useState<File | null>(null)
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null)
  const [transcribedText, setTranscribedText] = useState("")

  // Étape 2 : Revue des idées détectées
  const [reviewItems, setReviewItems] = useState<ReviewDraftItem[] | null>(null)
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null)
  const [isReExtracting, setIsReExtracting] = useState(false)

  const [isPending, startTransition] = useTransition()
  const [scanStatus, setScanStatus] = useState<string | null>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const isReviewStep = reviewItems !== null

  function resetAll() {
    setTab("photo")
    setTextContent("")
    setPhotoFile(null)
    if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl)
    setPhotoPreviewUrl(null)
    setTranscribedText("")
    setReviewItems(null)
    setFallbackNotice(null)
    setIsReExtracting(false)
    setScanStatus(null)
  }

  async function handleFileSelected(file: File | undefined) {
    if (!file) return
    if (!file.type.startsWith("image/")) {
      toast.error("Veuillez sélectionner un fichier image valide.")
      return
    }
    const optimized = await optimizeImageForOcr(file)
    if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl)
    const url = URL.createObjectURL(optimized)
    setPhotoFile(optimized)
    setPhotoPreviewUrl(url)
    setReviewItems(null)
    setFallbackNotice(null)
    setTranscribedText("")
  }

  function handleExtract() {
    if (tab === "photo") {
      if (!photoFile) {
        toast.error("Veuillez d'abord prendre ou choisir une photo.")
        return
      }

      startTransition(async () => {
        try {
          setScanStatus("1/2 Lecture du planning...")
          const formData = new FormData()
          formData.append("image", photoFile)
          formData.append("importMode", "planning")
          const result = await scanImageClient(formData, (percent, label) => {
            setScanStatus(`1/2 ${label} (${percent}%)`)
          })

          setTranscribedText(result.transcribedText)
          setScanStatus("2/2 Génération des recettes basiques...")
          const enriched = await enrichMealsWithBasicRecipes(
            result.result.meals
          )
          setReviewItems(enriched.items)
          setFallbackNotice(enriched.fallbackNotice)
          toast.success(
            `${enriched.items.length} idée${enriched.items.length > 1 ? "s" : ""} détectée${enriched.items.length > 1 ? "s" : ""}`
          )
        } catch (err) {
          toast.error(actionErrorMessage(err))
        } finally {
          setScanStatus(null)
        }
      })
      return
    }

    const content = textContent.trim()
    if (!content) {
      toast.error("Veuillez saisir vos idées de repas ou coller votre liste.")
      return
    }

    startTransition(async () => {
      try {
        setScanStatus("1/2 Lecture de votre liste...")
        const batch = await extractRecipeAction({
          mode: "text",
          content,
          importMode: "planning",
        })
        setScanStatus("2/2 Génération des recettes basiques...")
        const enriched = await enrichMealsWithBasicRecipes(batch.meals)
        setReviewItems(enriched.items)
        setFallbackNotice(enriched.fallbackNotice)
        toast.success(
          `${enriched.items.length} idée${enriched.items.length > 1 ? "s" : ""} détectée${enriched.items.length > 1 ? "s" : ""}`
        )
      } catch (err) {
        toast.error(actionErrorMessage(err))
      } finally {
        setScanStatus(null)
      }
    })
  }

  async function handleReExtractText(correctedText: string) {
    const trimmed = correctedText.trim()
    if (!trimmed) return
    setIsReExtracting(true)
    try {
      const batch = extractMealsFromText(trimmed, "image", "list", {
        splitCompoundDishes: true,
      })
      if (batch.meals.length === 0) {
        toast.error("Aucun plat détecté dans le texte corrigé.")
        return
      }
      const enriched = await enrichMealsWithBasicRecipes(batch.meals)
      setTranscribedText(trimmed)
      setReviewItems(enriched.items)
      setFallbackNotice(enriched.fallbackNotice)
      toast.success(
        `Planning ré-extrait : ${enriched.items.length} idée${enriched.items.length > 1 ? "s" : ""} détectée${enriched.items.length > 1 ? "s" : ""}`
      )
    } catch (err) {
      toast.error(actionErrorMessage(err))
    } finally {
      setIsReExtracting(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) resetAll()
      }}
    >
      {trigger ? (
        <DialogTrigger asChild>{trigger}</DialogTrigger>
      ) : !isControlled ? (
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="tap-press min-h-11 gap-1.5 rounded-xl border-primary/30 bg-primary/10 text-xs font-semibold text-primary shadow-2xs transition-all hover:bg-primary/20 sm:text-sm"
          >
            <Camera className="size-4 text-primary" />
            <span>Scanner un planning</span>
          </Button>
        </DialogTrigger>
      ) : null}

      <DialogContent
        mobileLayout="fullscreen"
        className={isReviewStep ? "sm:max-w-2xl" : "sm:max-w-xl"}
      >
        <DialogHeader className="shrink-0 border-b border-line bg-surface px-4 pb-3 pt-[max(0.875rem,env(safe-area-inset-top))] pr-14 sm:px-6 sm:py-4 sm:pr-14">
          <div className="flex items-center gap-2.5">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              {isReviewStep ? (
                <Layers className="size-4" />
              ) : (
                <Camera className="size-4" />
              )}
            </div>
            <div className="min-w-0">
              <DialogTitle className="font-fraunces text-lg text-ink">
                {isReviewStep
                  ? "Revue des idées détectées"
                  : "Scanner un planning papier"}
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                {isReviewStep
                  ? "Vérifiez vos idées, ajustez les recettes basiques générées et tranchez les doublons avant d'enregistrer dans votre carnet."
                  : "Importez un planning papier ou une liste de repas dans votre carnet d'idées, avec recettes basiques modifiables et gestion des doublons."}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {!isReviewStep ? (
          <>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6 flex flex-col gap-4">
              {/* Onglets Photo de planning (défaut) vs Texte / Liste */}
              <div className="grid grid-cols-2 rounded-xl bg-muted/60 p-1 text-xs font-medium">
                <button
                  type="button"
                  className={cn(
                    "flex min-h-10 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 transition-all",
                    tab === "photo"
                      ? "bg-surface font-semibold text-ink shadow-xs"
                      : "text-muted-foreground hover:text-ink"
                  )}
                  onClick={() => setTab("photo")}
                >
                  <Camera className="size-3.5 shrink-0" />
                  <span className="truncate whitespace-nowrap">
                    Photo de planning
                  </span>
                </button>
                <button
                  type="button"
                  className={cn(
                    "flex min-h-10 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 transition-all",
                    tab === "text"
                      ? "bg-surface font-semibold text-ink shadow-xs"
                      : "text-muted-foreground hover:text-ink"
                  )}
                  onClick={() => setTab("text")}
                >
                  <TextQuote className="size-3.5 shrink-0" />
                  <span className="truncate whitespace-nowrap">
                    Texte / Liste
                  </span>
                </button>
              </div>

              {tab === "photo" ? (
                <div className="flex flex-col gap-3">
                  <input
                    ref={cameraInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="hidden"
                    onChange={(e) => {
                      handleFileSelected(e.target.files?.[0])
                      e.target.value = ""
                    }}
                  />
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      handleFileSelected(e.target.files?.[0])
                      e.target.value = ""
                    }}
                  />

                  {photoPreviewUrl ? (
                    <div className="relative flex flex-col items-center gap-2 rounded-xl border border-line bg-bg/60 p-3">
                      <img
                        src={photoPreviewUrl}
                        alt="Aperçu du planning"
                        className="max-h-52 w-auto rounded-lg object-contain shadow-xs"
                      />
                      <div className="flex max-w-full items-center gap-2 text-xs text-muted-foreground">
                        <span className="truncate">{photoFile?.name}</span>
                        <span>·</span>
                        <span className="shrink-0">
                          {photoFile
                            ? `${Math.round(photoFile.size / 1024)} Ko`
                            : ""}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap justify-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="min-h-10 rounded-xl text-xs"
                          onClick={() => fileInputRef.current?.click()}
                          disabled={isPending}
                        >
                          Changer d&apos;image
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="min-h-10 rounded-xl text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                          onClick={() => {
                            setPhotoFile(null)
                            if (photoPreviewUrl) {
                              URL.revokeObjectURL(photoPreviewUrl)
                            }
                            setPhotoPreviewUrl(null)
                          }}
                          disabled={isPending}
                        >
                          <Trash2 className="size-3.5" />
                          <span>Supprimer</span>
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-line bg-bg/50 p-6 text-center">
                      <div className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
                        <Camera className="size-6" />
                      </div>
                      <div>
                        <p className="text-sm font-medium text-ink">
                          Photographiez votre planning papier
                        </p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          Semainier manuscrit, feuille sur le frigo ou liste de
                          plats.
                        </p>
                      </div>
                      <div className="flex flex-wrap justify-center gap-2 pt-1">
                        <Button
                          type="button"
                          variant="default"
                          size="sm"
                          className="min-h-11 gap-1.5 rounded-xl"
                          onClick={() => cameraInputRef.current?.click()}
                        >
                          <Camera className="size-4" />
                          <span>Prendre une photo</span>
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="min-h-11 gap-1.5 rounded-xl"
                          onClick={() => fileInputRef.current?.click()}
                        >
                          <ImageIcon className="size-4" />
                          <span>Choisir une image</span>
                        </Button>
                      </div>
                    </div>
                  )}
                  <p className="text-[11px] text-muted-foreground">
                    Sur smartphone, le bouton « Prendre une photo » ouvre
                    directement l&apos;appareil photo.
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <Textarea
                    value={textContent}
                    onChange={(e) => setTextContent(e.target.value)}
                    placeholder={`Collez ou dictez un planning ou une liste d'idées de plats...\n\nExemples :\nLundi midi : Haricots verts / Poisson\nLundi soir : Pizza maison\nMardi midi : Lasagnes\nMardi soir : Quiche aux poireaux`}
                    rows={7}
                    className="resize-none bg-surface font-sans text-xs"
                    disabled={isPending}
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Astuce : vous pouvez aussi dicter votre liste au micro du
                    clavier sur mobile.
                  </p>
                </div>
              )}
            </div>

            <div className="shrink-0 flex items-center gap-2 border-t border-line bg-surface px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:justify-end sm:px-6">
              <Button
                type="button"
                variant="outline"
                className="min-h-11 shrink-0 rounded-xl"
                onClick={() => setOpen(false)}
                disabled={isPending}
              >
                Annuler
              </Button>
              <Button
                type="button"
                onClick={handleExtract}
                disabled={
                  isPending ||
                  (tab === "text" && !textContent.trim()) ||
                  (tab === "photo" && !photoFile)
                }
                className="min-h-11 flex-1 gap-2 rounded-xl sm:flex-initial"
              >
                {isPending ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    <span>
                      {scanStatus ||
                        (tab === "photo"
                          ? "1/2 Lecture du planning..."
                          : "Extraction des plats...")}
                    </span>
                  </>
                ) : (
                  <>
                    <Sparkles className="size-4" />
                    <span>
                      {tab === "photo"
                        ? "Analyser le planning"
                        : "Extraire les idées"}
                    </span>
                  </>
                )}
              </Button>
            </div>
          </>
        ) : (
          <ImportReviewPanel
            items={reviewItems}
            existingMeals={existingMeals}
            fallbackNotice={fallbackNotice}
            transcribedText={transcribedText || undefined}
            onItemsChange={setReviewItems}
            onReExtractText={transcribedText ? handleReExtractText : undefined}
            isReExtracting={isReExtracting}
            onBack={() => {
              setReviewItems(null)
              setFallbackNotice(null)
            }}
            onCommitted={(meals) => {
              if (meals.length > 0) {
                onBatchImported?.(meals)
              }
              setOpen(false)
              resetAll()
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
