"use client"

import { useRef, useState, useTransition } from "react"
import {
  BookOpen,
  CalendarDays,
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
  extractRecipesFromTextLocal,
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

type ImportMode = "planning" | "recipe"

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

function needsDefaultIngredients(meal: ExtractedRecipe): boolean {
  return meal.detailedIngredients.length === 0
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
    if (!needsDefaultIngredients(meal)) continue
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
          "IA indisponible : des recettes basiques locales ont été appliquées."
      }
    } catch {
      fallbackNotice =
        "Impossible de joindre l'IA : les ingrédients par défaut locaux ont été conservés."
    }
  }

  const inputs: ReviewRecipeInput[] = meals.map((meal) => {
    if (!needsDefaultIngredients(meal)) {
      return {
        title: meal.title,
        detailedIngredients: meal.detailedIngredients,
        isDefaultRecipe: meal.isDefaultRecipe,
        recipeSource: meal.recipeSource,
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
  defaultImportMode = "planning",
  trigger,
}: {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  onBatchImported?: (meals: MealWithIngredients[]) => void
  existingMeals?: MealWithIngredients[]
  defaultImportMode?: ImportMode
  trigger?: React.ReactNode
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const isControlled = controlledOpen !== undefined
  const open = isControlled ? controlledOpen : uncontrolledOpen

  const [importMode, setImportMode] = useState<ImportMode>(defaultImportMode)
  const [tab, setTab] = useState<"photo" | "text">("photo")
  const [textContent, setTextContent] = useState("")
  const [photoFile, setPhotoFile] = useState<File | null>(null)
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null)
  const [transcribedText, setTranscribedText] = useState("")

  // Étape de revue des idées / recettes détectées
  const [reviewItems, setReviewItems] = useState<ReviewDraftItem[] | null>(null)
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null)
  const [isReExtracting, setIsReExtracting] = useState(false)

  const [isPending, startTransition] = useTransition()
  const [scanStatus, setScanStatus] = useState<string | null>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const isReviewStep = reviewItems !== null
  const isRecipeMode = importMode === "recipe"

  function resetAll() {
    setImportMode(defaultImportMode)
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

  function handleOpenChange(next: boolean) {
    if (next) setImportMode(defaultImportMode)
    if (!isControlled) setUncontrolledOpen(next)
    controlledOnOpenChange?.(next)
    if (!next) resetAll()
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

  async function prepareReviewMeals(
    meals: readonly ExtractedRecipe[],
    options?: { showStepStatus?: boolean; fallbackNotice?: string | null }
  ): Promise<{ items: ReviewDraftItem[]; fallbackNotice: string | null }> {
    if (meals.some(needsDefaultIngredients)) {
      if (options?.showStepStatus) {
        setScanStatus("2/2 Ingrédients par défaut...")
      }
      const enriched = await enrichMealsWithBasicRecipes(meals)
      return {
        items: enriched.items,
        fallbackNotice: enriched.fallbackNotice ?? options?.fallbackNotice ?? null,
      }
    }
    return {
      items: createReviewDraftItems(meals),
      fallbackNotice: options?.fallbackNotice ?? null,
    }
  }

  function handleExtract() {
    if (tab === "photo") {
      if (!photoFile) {
        toast.error("Veuillez d'abord prendre ou choisir une photo.")
        return
      }

      startTransition(async () => {
        try {
          if (importMode === "recipe") {
            setScanStatus("Lecture des recettes...")
            const formData = new FormData()
            formData.append("image", photoFile)
            formData.append("importMode", "recipe")
            const result = await scanImageClient(formData, (percent, label) => {
              setScanStatus(`${label} (${percent}%)`)
            })

            setTranscribedText(result.transcribedText)
            const prepared = await prepareReviewMeals(result.result.meals, {
              showStepStatus: true,
            })
            setReviewItems(prepared.items)
            setFallbackNotice(prepared.fallbackNotice)
            toast.success(
              `${prepared.items.length} recette${prepared.items.length > 1 ? "s" : ""} extraite${prepared.items.length > 1 ? "s" : ""}`
            )
            return
          }

          setScanStatus("1/2 Lecture du planning...")
          const formData = new FormData()
          formData.append("image", photoFile)
          formData.append("importMode", "planning")
          const result = await scanImageClient(formData, (percent, label) => {
            setScanStatus(`1/2 ${label} (${percent}%)`)
          })

          setTranscribedText(result.transcribedText)
          const prepared = await prepareReviewMeals(result.result.meals, {
            showStepStatus: true,
          })
          setReviewItems(prepared.items)
          setFallbackNotice(prepared.fallbackNotice)
          toast.success(
            `${prepared.items.length} idée${prepared.items.length > 1 ? "s" : ""} détectée${prepared.items.length > 1 ? "s" : ""}`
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
      toast.error(
        isRecipeMode
          ? "Veuillez saisir ou coller une ou plusieurs recettes."
          : "Veuillez saisir vos idées de repas ou coller votre liste."
      )
      return
    }

    startTransition(async () => {
      try {
        if (importMode === "recipe") {
          setScanStatus("Analyse des recettes...")
          const batch = await extractRecipeAction({
            mode: "text",
            content,
            importMode: "recipe",
          })
          const prepared = await prepareReviewMeals(batch.meals, {
            showStepStatus: true,
            fallbackNotice: batch.fallbackNotice ?? null,
          })
          setReviewItems(prepared.items)
          setFallbackNotice(prepared.fallbackNotice)
          toast.success(
            `${prepared.items.length} recette${prepared.items.length > 1 ? "s" : ""} extraite${prepared.items.length > 1 ? "s" : ""}`
          )
          return
        }

        setScanStatus("1/2 Lecture de votre liste...")
        const batch = await extractRecipeAction({
          mode: "text",
          content,
          importMode: "planning",
        })
        const prepared = await prepareReviewMeals(batch.meals, {
          showStepStatus: true,
          fallbackNotice: batch.fallbackNotice ?? null,
        })
        setReviewItems(prepared.items)
        setFallbackNotice(prepared.fallbackNotice)
        toast.success(
          `${prepared.items.length} idée${prepared.items.length > 1 ? "s" : ""} détectée${prepared.items.length > 1 ? "s" : ""}`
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
      if (importMode === "recipe") {
        const batch = extractRecipesFromTextLocal(trimmed, "image")
        if (batch.meals.length === 0) {
          toast.error("Aucune recette détectée dans le texte corrigé.")
          return
        }
        setTranscribedText(trimmed)
        const prepared = await prepareReviewMeals(batch.meals)
        setReviewItems(prepared.items)
        setFallbackNotice(prepared.fallbackNotice)
        toast.success(
          `Recettes ré-extraites : ${prepared.items.length} recette${prepared.items.length > 1 ? "s" : ""} détectée${prepared.items.length > 1 ? "s" : ""}`
        )
        return
      }

      const batch = extractMealsFromText(trimmed, "image", "list", {
        splitCompoundDishes: true,
      })
      if (batch.meals.length === 0) {
        toast.error("Aucun plat détecté dans le texte corrigé.")
        return
      }
      setTranscribedText(trimmed)
      const prepared = await prepareReviewMeals(batch.meals)
      setReviewItems(prepared.items)
      setFallbackNotice(prepared.fallbackNotice)
      toast.success(
        `Planning ré-extrait : ${prepared.items.length} idée${prepared.items.length > 1 ? "s" : ""} détectée${prepared.items.length > 1 ? "s" : ""}`
      )
    } catch (err) {
      toast.error(actionErrorMessage(err))
    } finally {
      setIsReExtracting(false)
    }
  }

  const dialogTitle = isReviewStep
    ? isRecipeMode
      ? "Revue des recettes"
      : "Revue des idées"
    : isRecipeMode
      ? "Analyser des recettes"
      : "Analyser planning & liste"

  const dialogDescription = isReviewStep
    ? "Vérifiez vos plats avant d'enregistrer."
    : "Importez un planning, une liste ou des recettes."

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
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
            <span>Analyser planning / recettes</span>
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
              ) : isRecipeMode ? (
                <BookOpen className="size-4" />
              ) : (
                <Camera className="size-4" />
              )}
            </div>
            <div className="min-w-0">
              <DialogTitle className="font-fraunces text-lg text-ink">
                {dialogTitle}
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                {dialogDescription}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {!isReviewStep ? (
          <>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
              {/* Sélecteur de mode : Planning vs Recette(s) */}
              <div
                role="radiogroup"
                aria-label="Type de contenu à importer"
                className="grid grid-cols-2 gap-2"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={importMode === "planning"}
                  disabled={isPending}
                  onClick={() => setImportMode("planning")}
                  className={cn(
                    "tap-press flex min-h-16 flex-col items-start gap-1 rounded-xl border p-3 text-left transition-all",
                    importMode === "planning"
                      ? "border-primary bg-primary/8 shadow-2xs"
                      : "border-line bg-bg/60 hover:bg-muted/50"
                  )}
                >
                  <div className="flex items-center gap-1.5">
                    <CalendarDays
                      className={cn(
                        "size-4 shrink-0",
                        importMode === "planning"
                          ? "text-primary"
                          : "text-muted-foreground"
                      )}
                    />
                    <span className="font-fraunces text-sm font-bold text-ink">
                      Planning &amp; Liste
                    </span>
                  </div>
                  <span className="text-[11px] leading-snug text-muted-foreground">
                    Semainier ou liste de plats
                  </span>
                </button>

                <button
                  type="button"
                  role="radio"
                  aria-checked={importMode === "recipe"}
                  disabled={isPending}
                  onClick={() => setImportMode("recipe")}
                  className={cn(
                    "tap-press flex min-h-16 flex-col items-start gap-1 rounded-xl border p-3 text-left transition-all",
                    importMode === "recipe"
                      ? "border-primary bg-primary/8 shadow-2xs"
                      : "border-line bg-bg/60 hover:bg-muted/50"
                  )}
                >
                  <div className="flex items-center gap-1.5">
                    <BookOpen
                      className={cn(
                        "size-4 shrink-0",
                        importMode === "recipe"
                          ? "text-primary"
                          : "text-muted-foreground"
                      )}
                    />
                    <span className="font-fraunces text-sm font-bold text-ink">
                      Recette(s)
                    </span>
                  </div>
                  <span className="text-[11px] leading-snug text-muted-foreground">
                    Avec ou sans ingrédients
                  </span>
                </button>
              </div>

              {/* Onglets Photo vs Texte */}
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
                  <span className="sm:hidden">Photo</span>
                  <span className="hidden truncate whitespace-nowrap sm:inline">
                    {isRecipeMode ? "Photo de recette(s)" : "Photo de planning"}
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
                  <span className="sm:hidden">Texte</span>
                  <span className="hidden truncate whitespace-nowrap sm:inline">
                    {isRecipeMode ? "Texte de recette(s)" : "Texte / Liste"}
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
                        alt={
                          isRecipeMode
                            ? "Aperçu de la recette"
                            : "Aperçu du planning"
                        }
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
                    <div className="flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed border-line bg-bg/50 p-4 text-center sm:p-6">
                      <div className="flex size-11 items-center justify-center rounded-full bg-primary/10 text-primary">
                        {isRecipeMode ? (
                          <BookOpen className="size-5" />
                        ) : (
                          <Camera className="size-5" />
                        )}
                      </div>
                      <div>
                        <p className="text-sm font-medium text-ink">
                          {isRecipeMode
                            ? "Photo de recette(s)"
                            : "Photo d'un planning ou d'une liste"}
                        </p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {isRecipeMode
                            ? "Livre, fiche ou capture d'écran."
                            : "Semainier manuscrit ou liste de plats."}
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
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <Textarea
                    value={textContent}
                    onChange={(e) => setTextContent(e.target.value)}
                    placeholder={
                      isRecipeMode
                        ? "Collez une ou plusieurs recettes (ou noms de plats)...\n\nEx :\nQuiche aux poireaux\n- 1 pâte brisée, 3 poireaux, 3 oeufs"
                        : "Collez ou dictez un planning ou une liste...\n\nEx :\nLundi midi : Haricots verts / Poisson\nLundi soir : Pizza maison"
                    }
                    rows={7}
                    className="resize-none bg-surface font-sans text-xs"
                    disabled={isPending}
                  />
                  <p className="hidden text-[11px] text-muted-foreground sm:block">
                    {isRecipeMode
                      ? "Plusieurs recettes acceptées à la suite ; les ingrédients manquants seront complétés."
                      : "Vous pouvez aussi dicter votre liste au micro du clavier."}
                  </p>
                </div>
              )}
            </div>

            <div className="shrink-0 flex items-center gap-2 border-t border-line bg-surface px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:justify-end sm:px-6">
              <Button
                type="button"
                variant="outline"
                className="min-h-11 shrink-0 rounded-xl"
                onClick={() => handleOpenChange(false)}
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
                    <span className="truncate">
                      {scanStatus ||
                        (isRecipeMode
                          ? "Analyse des recettes..."
                          : tab === "photo"
                            ? "1/2 Lecture du planning..."
                            : "Extraction des plats...")}
                    </span>
                  </>
                ) : (
                  <>
                    <Sparkles className="size-4" />
                    <span className="sm:hidden">Analyser</span>
                    <span className="hidden sm:inline">
                      {isRecipeMode
                        ? "Analyser les recettes"
                        : tab === "photo"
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
            importKind={importMode}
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
              handleOpenChange(false)
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
