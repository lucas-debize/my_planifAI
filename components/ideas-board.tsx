"use client"

import { useMemo, useRef, useState, useTransition } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import {
  AlertCircle,
  Camera,
  Check,
  CheckCircle2,
  CopyCheck,
  Download,
  Loader2,
  MoreHorizontal,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react"
import { toast } from "sonner"
import { PageHeader } from "@/components/page-header"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { ScrollArea } from "@/components/ui/scroll-area"
import { MagicRecipeDialog } from "@/components/magic-recipe-dialog"
import { CatalogDuplicatesDialog } from "@/components/catalog-duplicates-dialog"
import { IdeasExportDialog } from "@/components/ideas-export-dialog"
import { ImportReviewPanel } from "@/components/import-review-panel"
import { ingredientCountLabel } from "@/components/meal-picker"
import {
  importPersonalMealsAction,
  importFamilyMealsAction,
  deleteMeal,
  deleteAllMealsAction,
  fillMissingRecipesBatchAction,
  setMealBigMealAction,
} from "@/lib/actions/meals"
import {
  createReviewDraftItems,
  type ReviewDraftItem,
} from "@/lib/domain/import-review"
import { findCatalogDuplicatePairs } from "@/lib/domain/meal-similarity"
import {
  MAX_IMPORT_FILE_BYTES,
  parseMealsImportJson,
} from "@/lib/domain/meals-export"
import { actionErrorMessage } from "@/lib/errors"
import { tapFeedback } from "@/hooks/use-press"
import { cn } from "@/lib/utils"
import {
  getMealsNeedingIngredients,
  isLeftoverMealName,
  type MealWithIngredients,
} from "@/lib/domain/meals"

type BigMealOverride = { value: boolean; atServerValue: boolean }

function resolveEffectiveBigMeal(
  meal: MealWithIngredients,
  overrides: Record<string, BigMealOverride>
): boolean {
  const override = overrides[meal.id]
  const serverValue = Boolean(meal.isBigMeal)
  if (override && serverValue === override.atServerValue) {
    return override.value
  }
  return serverValue
}

export function IdeasBoard({
  meals,
  personalMeals = [],
  familyMeals = [],
  isFamilyMode = false,
  scopeDisplayName,
}: {
  meals: MealWithIngredients[]
  personalMeals?: MealWithIngredients[]
  familyMeals?: MealWithIngredients[]
  isFamilyMode?: boolean
  scopeDisplayName?: string
}) {
  const router = useRouter()
  const [query, setQuery] = useState("")
  const [onlyBigMeals, setOnlyBigMeals] = useState(false)
  const [bigMealOverrides, setBigMealOverrides] = useState<
    Record<string, BigMealOverride>
  >({})
  const [pendingBigMealIds, setPendingBigMealIds] = useState<Set<string>>(
    () => new Set()
  )
  const [importOpen, setImportOpen] = useState(false)
  const [magicOpen, setMagicOpen] = useState(false)
  const [duplicatesOpen, setDuplicatesOpen] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [backupReviewItems, setBackupReviewItems] = useState<
    ReviewDraftItem[] | null
  >(null)
  const backupFileInputRef = useRef<HTMLInputElement>(null)
  const [selectedMealIds, setSelectedMealIds] = useState<Set<string>>(new Set())
  const [isImporting, startImportTransition] = useTransition()
  const [mealToDelete, setMealToDelete] = useState<MealWithIngredients | null>(
    null
  )
  const [isDeleting, setIsDeleting] = useState(false)
  const [confirmClearAllOpen, setConfirmClearAllOpen] = useState(false)
  const [isClearingAll, setIsClearingAll] = useState(false)
  const [bulkFillProgress, setBulkFillProgress] = useState<{
    current: number
    total: number
  } | null>(null)
  const [bulkFillResult, setBulkFillResult] = useState<{
    updatedCount: number
    skippedNames: string[]
  } | null>(null)

  const isBulkFilling = bulkFillProgress !== null

  async function handleBackupFileSelected(file: File | undefined) {
    if (!file) return
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      toast.error("Le fichier est trop volumineux (maximum 2 Mo).")
      return
    }
    try {
      const text = await file.text()
      const parsed = parseMealsImportJson(text)
      setBackupReviewItems(createReviewDraftItems(parsed))
    } catch (err) {
      toast.error(actionErrorMessage(err))
    }
  }

  async function handleConfirmDeleteAll() {
    setIsClearingAll(true)
    try {
      const res = await deleteAllMealsAction()
      toast.success(
        res.count > 0
          ? `${res.count} idée${res.count > 1 ? "s" : ""} supprimée${res.count > 1 ? "s" : ""}`
          : "Toutes les idées ont été supprimées"
      )
      setConfirmClearAllOpen(false)
      router.refresh()
    } catch (err) {
      toast.error(actionErrorMessage(err))
    } finally {
      setIsClearingAll(false)
    }
  }

  async function handleConfirmDelete() {
    if (!mealToDelete) return
    setIsDeleting(true)
    try {
      await deleteMeal(mealToDelete.id)
      toast.success(`Plat « ${mealToDelete.name} » supprimé`)
      setMealToDelete(null)
      router.refresh()
    } catch (err) {
      toast.error(actionErrorMessage(err))
    } finally {
      setIsDeleting(false)
    }
  }

  function getEffectiveBigMeal(meal: MealWithIngredients): boolean {
    return resolveEffectiveBigMeal(meal, bigMealOverrides)
  }

  async function handleToggleBigMeal(
    meal: MealWithIngredients,
    nextValue: boolean
  ) {
    if (pendingBigMealIds.has(meal.id)) return

    tapFeedback()
    const serverValue = Boolean(meal.isBigMeal)

    setPendingBigMealIds((prev) => {
      const next = new Set(prev)
      next.add(meal.id)
      return next
    })
    setBigMealOverrides((prev) => ({
      ...prev,
      [meal.id]: { value: nextValue, atServerValue: serverValue },
    }))

    try {
      const saved = await setMealBigMealAction({
        mealId: meal.id,
        isBigMeal: nextValue,
      })
      setBigMealOverrides((prev) => ({
        ...prev,
        [meal.id]: { value: saved.isBigMeal, atServerValue: serverValue },
      }))
      router.refresh()
    } catch (err) {
      setBigMealOverrides((prev) => {
        const next = { ...prev }
        delete next[meal.id]
        return next
      })
      toast.error(actionErrorMessage(err))
    } finally {
      setPendingBigMealIds((prev) => {
        const next = new Set(prev)
        next.delete(meal.id)
        return next
      })
    }
  }

  const bigMealsCount = useMemo(
    () =>
      meals.filter(
        (meal) =>
          !isLeftoverMealName(meal.name) &&
          resolveEffectiveBigMeal(meal, bigMealOverrides)
      ).length,
    [meals, bigMealOverrides]
  )

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = [...meals].sort((a, b) => a.name.localeCompare(b.name, "fr"))
    return list.filter((meal) => {
      if (
        onlyBigMeals &&
        (isLeftoverMealName(meal.name) ||
          !resolveEffectiveBigMeal(meal, bigMealOverrides))
      ) {
        return false
      }
      if (!q) return true
      if (meal.name.toLowerCase().includes(q)) return true
      return meal.ingredients.some((ingredient) =>
        ingredient.name.toLowerCase().includes(q)
      )
    })
  }, [meals, query, onlyBigMeals, bigMealOverrides])

  const duplicateCount = useMemo(
    () => findCatalogDuplicatePairs(meals).length,
    [meals]
  )

  const mealsWithoutIngredients = useMemo(
    () => getMealsNeedingIngredients(meals),
    [meals]
  )

  async function handleBulkFillMissingRecipes() {
    if (isBulkFilling || mealsWithoutIngredients.length === 0) return

    const targetIds = mealsWithoutIngredients.map((meal) => meal.id)
    const total = targetIds.length
    const BATCH_SIZE = 15

    setBulkFillProgress({ current: 0, total })
    let totalUpdated = 0
    const skippedNames: string[] = []

    try {
      for (let offset = 0; offset < targetIds.length; offset += BATCH_SIZE) {
        const chunk = targetIds.slice(offset, offset + BATCH_SIZE)
        const res = await fillMissingRecipesBatchAction(chunk)
        totalUpdated += res.updatedCount
        skippedNames.push(...res.skippedNames)
        setBulkFillProgress({
          current: Math.min(offset + chunk.length, total),
          total,
        })
      }
      router.refresh()
      setBulkFillResult({
        updatedCount: totalUpdated,
        skippedNames,
      })
    } catch (err) {
      if (totalUpdated > 0) {
        router.refresh()
      }
      toast.error(actionErrorMessage(err))
    } finally {
      setBulkFillProgress(null)
    }
  }

  const importableMeals = isFamilyMode ? personalMeals : familyMeals

  function toggleMeal(id: string) {
    setSelectedMealIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleAll() {
    if (selectedMealIds.size === importableMeals.length) {
      setSelectedMealIds(new Set())
    } else {
      setSelectedMealIds(new Set(importableMeals.map((m) => m.id)))
    }
  }

  function handleImport() {
    if (selectedMealIds.size === 0) return
    const ids = Array.from(selectedMealIds)
    startImportTransition(async () => {
      try {
        if (isFamilyMode) {
          await importPersonalMealsAction({ mealIds: ids })
          toast.success(
            `${ids.length} recette${ids.length > 1 ? "s" : ""} importée${ids.length > 1 ? "s" : ""} dans la famille`
          )
        } else {
          await importFamilyMealsAction({ mealIds: ids })
          toast.success(
            `${ids.length} recette${ids.length > 1 ? "s" : ""} importée${ids.length > 1 ? "s" : ""} dans mes idées`
          )
        }
        setImportOpen(false)
        setSelectedMealIds(new Set())
      } catch (err) {
        toast.error(actionErrorMessage(err))
      }
    })
  }

  return (
    <>
      <input
        ref={backupFileInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={(e) => {
          handleBackupFileSelected(e.target.files?.[0])
          e.target.value = ""
        }}
      />

      <PageHeader
        title="Idées"
        actions={
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="tap-press min-h-10 min-w-10 gap-1.5 rounded-xl border-line bg-surface px-2.5 text-xs font-semibold shadow-2xs hover:bg-muted"
                aria-label={
                  duplicateCount > 0
                    ? `Options du carnet d'idées (${duplicateCount} doublon${duplicateCount > 1 ? "s" : ""} détecté${duplicateCount > 1 ? "s" : ""})`
                    : "Options du carnet d'idées"
                }
              >
                <MoreHorizontal className="size-4" />
                <span className="hidden sm:inline">Options</span>
                {duplicateCount > 0 ? (
                  <span className="inline-flex min-w-5 items-center justify-center rounded-full border border-amber-500/35 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold leading-none text-amber-800 dark:text-amber-300">
                    {duplicateCount}
                  </span>
                ) : null}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-72 rounded-xl border border-line bg-surface p-1.5 shadow-lg"
            >
              <DropdownMenuItem
                onClick={() => setMagicOpen(true)}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium"
              >
                <Sparkles className="size-4 text-primary" />
                <span>Analyser (photo / texte)</span>
              </DropdownMenuItem>
              {mealsWithoutIngredients.length > 0 ? (
                <DropdownMenuItem
                  onClick={handleBulkFillMissingRecipes}
                  disabled={isBulkFilling}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium"
                >
                  {isBulkFilling ? (
                    <Loader2 className="size-4 animate-spin text-primary" />
                  ) : (
                    <Sparkles className="size-4 text-primary" />
                  )}
                  <span>
                    Compléter les recettes vides ({mealsWithoutIngredients.length})
                  </span>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                onClick={() => setDuplicatesOpen(true)}
                className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs font-medium"
              >
                <span className="flex items-center gap-2">
                  <CopyCheck className="size-4 text-primary" />
                  <span>Détecter les doublons</span>
                </span>
                {duplicateCount > 0 ? (
                  <span className="inline-flex min-w-5 items-center justify-center rounded-full border border-amber-500/35 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300">
                    {duplicateCount}
                  </span>
                ) : null}
              </DropdownMenuItem>
              {meals.length > 0 ? (
                <DropdownMenuItem
                  onClick={() => setExportOpen(true)}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium"
                >
                  <Download className="size-4 text-muted-foreground" />
                  <span>Exporter (.json / .txt)</span>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                onClick={() => backupFileInputRef.current?.click()}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium"
              >
                <Upload className="size-4 text-muted-foreground" />
                <span>Importer (.json)</span>
              </DropdownMenuItem>
              {importableMeals.length > 0 ? (
                <DropdownMenuItem
                  onClick={() => {
                    setSelectedMealIds(
                      new Set(importableMeals.map((m) => m.id))
                    )
                    setImportOpen(true)
                  }}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium"
                >
                  <Download className="size-4 text-muted-foreground" />
                  <span>
                    {isFamilyMode
                      ? "Importer mes recettes perso"
                      : "Importer les recettes du groupe"}
                  </span>
                </DropdownMenuItem>
              ) : null}
              {meals.length > 0 ? (
                <DropdownMenuItem
                  onClick={() => setConfirmClearAllOpen(true)}
                  className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-destructive hover:bg-destructive/10 focus:bg-destructive/10 focus:text-destructive"
                >
                  <Trash2 className="size-4 text-destructive" />
                  <span>Supprimer toutes les idées</span>
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        }
      />

      <div className="flex flex-col gap-3 px-4 pt-3 md:px-8">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            {meals.length} plat{meals.length > 1 ? "s" : ""} au catalogue
          </span>
          {meals.length > 0 ? (
            <button
              type="button"
              aria-pressed={onlyBigMeals}
              onClick={() => setOnlyBigMeals((v) => !v)}
              className={cn(
                "tap-press inline-flex min-h-8 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors",
                onlyBigMeals
                  ? "border-primary/40 bg-primary/12 font-semibold text-primary"
                  : "border-line/80 bg-surface font-medium text-muted-foreground hover:border-line hover:text-ink"
              )}
            >
              <span aria-hidden="true">🍲</span>
              <span>Gros plats</span>
              <span
                className={cn(
                  "inline-flex min-w-4 items-center justify-center rounded-full px-1 text-[11px] font-semibold tabular-nums",
                  onlyBigMeals
                    ? "bg-primary/15 text-primary"
                    : "bg-muted text-muted-foreground"
                )}
              >
                {bigMealsCount}
              </span>
            </button>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Rechercher un plat ou un ingrédient..."
              aria-label="Rechercher un plat ou un ingrédient"
              className="min-h-11 rounded-xl border-line/80 bg-surface pr-9 pl-10 shadow-2xs focus-visible:ring-primary/30"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="tap-press absolute top-1/2 right-3 -translate-y-1/2 text-muted-foreground hover:text-ink"
                aria-label="Effacer la recherche"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </div>

          <Button
            asChild
            size="sm"
            className="tap-press min-h-11 shrink-0 gap-1.5 rounded-xl px-3 text-xs font-semibold shadow-2xs transition-all sm:px-4"
          >
            <Link href="/idees/nouvelle">
              <Plus className="size-4" />
              <span className="hidden sm:inline">Ajouter une idée</span>
              <span className="sm:hidden">Ajouter</span>
            </Link>
          </Button>
        </div>

        {mealsWithoutIngredients.length > 0 || bulkFillProgress ? (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/5 px-3 py-2">
            <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-ink">
              <AlertCircle className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <span className="truncate">
                {bulkFillProgress
                  ? `Complétion ${bulkFillProgress.current}/${bulkFillProgress.total}...`
                  : `${mealsWithoutIngredients.length} sans ingrédients`}
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isBulkFilling}
              onClick={handleBulkFillMissingRecipes}
              className="tap-press h-8 shrink-0 gap-1.5 rounded-lg border-primary/30 bg-surface px-2.5 text-xs font-semibold text-primary hover:bg-primary/10 hover:text-primary"
            >
              {isBulkFilling ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Sparkles className="size-3.5" />
              )}
              <span>{isBulkFilling ? "En cours..." : "Compléter"}</span>
            </Button>
          </div>
        ) : null}
      </div>

      {meals.length === 0 ? (
        <div className="flex flex-col items-start gap-4 px-4 py-8 md:px-8">
          <p className="max-w-md text-base text-muted-foreground">
            Tes plats restent ici. Tu les reposes sur n&apos;importe quelle
            semaine.
          </p>
          <div className="flex w-full max-w-sm flex-col gap-2.5 sm:max-w-none sm:flex-row sm:flex-wrap">
            <Button
              type="button"
              onClick={() => setMagicOpen(true)}
              className="tap-press min-h-11 w-full gap-2 rounded-xl sm:w-auto"
            >
              <Camera className="size-4" />
              <span>Analyser un planning ou des recettes</span>
            </Button>
            <Button
              asChild
              variant="outline"
              className="tap-press min-h-11 w-full gap-2 rounded-xl border-line bg-surface sm:w-auto"
            >
              <Link href="/idees/nouvelle">
                <Plus className="size-4" />
                <span>Nouvelle idée</span>
              </Link>
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => backupFileInputRef.current?.click()}
              className="tap-press min-h-11 w-full gap-2 rounded-xl border-line bg-surface sm:w-auto"
            >
              <Upload className="size-4" />
              <span>Importer une sauvegarde</span>
            </Button>
          </div>
        </div>
      ) : filtered.length === 0 ? (
        <div className="mx-4 mt-6 flex flex-col items-center justify-center rounded-[1rem] border border-dashed border-border bg-surface/50 p-8 text-center md:mx-8">
          {onlyBigMeals && !query.trim() ? (
            <>
              <p className="font-fraunces text-lg text-ink">
                Aucun gros plat pour le moment
              </p>
              <p className="mt-1 max-w-sm text-sm text-muted-foreground">
                Active « 🍲 Gros plat » sur tes recettes familiales pour
                planifier automatiquement un reste au repas suivant.
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setOnlyBigMeals(false)}
                >
                  Voir tous les plats
                </Button>
              </div>
            </>
          ) : onlyBigMeals && query.trim() ? (
            <>
              <p className="font-fraunces text-lg text-ink">
                Aucun gros plat ne correspond à « {query.trim()} »
              </p>
              <p className="mt-1 max-w-sm text-sm text-muted-foreground">
                Essaie avec tous les plats ou modifie ta recherche.
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setOnlyBigMeals(false)}
                >
                  Voir tous les plats
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setQuery("")}
                >
                  Effacer la recherche
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="font-fraunces text-lg text-ink">
                Aucun plat ne correspond à «&nbsp;{query.trim()}&nbsp;»
              </p>
              <p className="mt-1 max-w-sm text-sm text-muted-foreground">
                Vérifie l’orthographe ou ajoute une nouvelle idée dans ton
                carnet.
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setQuery("")}
                >
                  Effacer la recherche
                </Button>
                <Button asChild size="sm">
                  <Link
                    href={`/idees/nouvelle?nom=${encodeURIComponent(query.trim())}`}
                  >
                    Créer «&nbsp;{query.trim()}&nbsp;»
                  </Link>
                </Button>
              </div>
            </>
          )}
        </div>
      ) : (
        <ul className="mt-4 grid gap-3.5 px-4 pb-8 sm:grid-cols-2 lg:grid-cols-3 md:px-8">
          {filtered.map((meal) => (
            <li key={meal.id}>
              <MealCardItem
                meal={meal}
                isFamilyMode={isFamilyMode}
                isBigMeal={getEffectiveBigMeal(meal)}
                isTogglingBigMeal={pendingBigMealIds.has(meal.id)}
                onToggleBigMeal={handleToggleBigMeal}
                onRequestDelete={setMealToDelete}
              />
            </li>
          ))}
        </ul>
      )}

      {/* Dialogue d'import des recettes (perso <-> famille) */}
      {importableMeals.length > 0 ? (
        <Dialog open={importOpen} onOpenChange={setImportOpen}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="font-fraunces text-lg">
                {isFamilyMode
                  ? "Importer mes recettes perso"
                  : "Importer les recettes du groupe"}
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                {isFamilyMode
                  ? "Copiez vos recettes personnelles vers le catalogue de la famille. En cas de doublon de nom, elles seront automatiquement renommées avec votre prénom."
                  : "Copiez des recettes partagées de votre groupe vers votre carnet d'idées personnel."}
              </DialogDescription>
            </DialogHeader>

            <div className="flex items-center justify-between border-b pt-1 pb-2 text-xs">
              <span className="text-muted-foreground">
                {selectedMealIds.size} sélectionnée
                {selectedMealIds.size > 1 ? "s" : ""} sur{" "}
                {importableMeals.length}
              </span>
              <button
                type="button"
                onClick={toggleAll}
                className="font-medium text-primary hover:underline"
              >
                {selectedMealIds.size === importableMeals.length
                  ? "Tout désélectionner"
                  : "Tout sélectionner"}
              </button>
            </div>

            <ScrollArea className="max-h-64 py-1">
              <div className="flex flex-col gap-2">
                {importableMeals.map((meal) => {
                  const checked = selectedMealIds.has(meal.id)
                  return (
                    <label
                      key={meal.id}
                      className="flex cursor-pointer items-center gap-3 rounded-lg p-2 hover:bg-muted"
                    >
                      <Checkbox
                        checked={checked}
                        onCheckedChange={() => toggleMeal(meal.id)}
                      />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-sm font-medium">
                          {meal.name}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {ingredientCountLabel(meal.ingredients.length)}
                        </span>
                      </div>
                    </label>
                  )
                })}
              </div>
            </ScrollArea>

            <DialogFooter className="mt-2">
              <Button
                variant="outline"
                type="button"
                onClick={() => setImportOpen(false)}
                disabled={isImporting}
              >
                Annuler
              </Button>
              <Button
                type="button"
                onClick={handleImport}
                disabled={selectedMealIds.size === 0 || isImporting}
              >
                {isImporting
                  ? "Import en cours..."
                  : `Importer (${selectedMealIds.size})`}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}

      {/* Dialogue de confirmation de suppression d'un plat */}
      <AlertDialog
        open={mealToDelete !== null}
        onOpenChange={(open) => !open && setMealToDelete(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Supprimer « {mealToDelete?.name} » ?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Les créneaux de planning qui utilisent ce plat deviendront vides.
              Cette action est irréversible.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting} className="min-h-11">
              Annuler
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={isDeleting}
              className="min-h-11"
              onClick={(e) => {
                e.preventDefault()
                handleConfirmDelete()
              }}
            >
              Supprimer
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Dialogue de confirmation de suppression de toutes les idées */}
      <AlertDialog
        open={confirmClearAllOpen}
        onOpenChange={setConfirmClearAllOpen}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="font-fraunces">
              Supprimer toutes les idées de repas ?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-xs text-muted-foreground sm:text-sm">
              Cette action supprimera définitivement l&apos;ensemble des{" "}
              {meals.length} plat{meals.length > 1 ? "s" : ""} de votre carnet{" "}
              {isFamilyMode ? "du groupe" : "personnel"}. Les créneaux du
              planning qui utilisent ces plats deviendront vides.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isClearingAll}>
              Annuler
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmDeleteAll}
              disabled={isClearingAll}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isClearingAll ? "Suppression..." : "Tout supprimer"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Dialogue d'import magique (planning ou recettes) */}
      <MagicRecipeDialog
        open={magicOpen}
        onOpenChange={setMagicOpen}
        existingMeals={meals}
        onBatchImported={() => router.refresh()}
      />

      {/* Dialogue de détection et fusion des doublons du carnet */}
      <CatalogDuplicatesDialog
        open={duplicatesOpen}
        onOpenChange={setDuplicatesOpen}
        meals={meals}
        onMerged={() => router.refresh()}
      />

      {/* Dialogue d'export des idées (JSON / Texte) */}
      <IdeasExportDialog
        open={exportOpen}
        onOpenChange={setExportOpen}
        meals={meals}
        isFamilyMode={isFamilyMode}
        scopeDisplayName={scopeDisplayName}
      />

      {/* Dialogue de confirmation après complétion groupée des recettes */}
      <Dialog
        open={bulkFillResult !== null}
        onOpenChange={(open) => {
          if (!open) setBulkFillResult(null)
        }}
      >
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <div className="flex items-center gap-2.5">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <CheckCircle2 className="size-5" />
              </div>
              <DialogTitle className="font-fraunces text-lg text-ink">
                Ingrédients ajoutés
              </DialogTitle>
            </div>
            {bulkFillResult ? (
              <DialogDescription className="pt-1.5 text-sm text-ink">
                {bulkFillResult.updatedCount} idée
                {bulkFillResult.updatedCount > 1 ? "s" : ""} complétée
                {bulkFillResult.updatedCount > 1 ? "s" : ""} avec des
                ingrédients par défaut.
              </DialogDescription>
            ) : null}
          </DialogHeader>

          {bulkFillResult && bulkFillResult.skippedNames.length > 0 ? (
            <p className="rounded-xl border border-line bg-bg/70 px-3 py-2 text-xs text-muted-foreground">
              {bulkFillResult.skippedNames.length} non complétée
              {bulkFillResult.skippedNames.length > 1 ? "s" : ""} (non-plats ou
              inconnus)
            </p>
          ) : null}

          <DialogFooter className="mt-1">
            <Button
              type="button"
              className="tap-press min-h-11 w-full rounded-xl font-semibold sm:w-auto"
              onClick={() => setBulkFillResult(null)}
            >
              Valider
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialogue de revue d'une sauvegarde JSON importée */}
      <Dialog
        open={backupReviewItems !== null}
        onOpenChange={(open) => {
          if (!open) setBackupReviewItems(null)
        }}
      >
        <DialogContent mobileLayout="fullscreen" className="sm:max-w-2xl">
          <DialogHeader className="shrink-0 border-b border-line bg-surface px-4 pb-3 pt-[max(0.875rem,env(safe-area-inset-top))] pr-14 sm:px-6 sm:py-4 sm:pr-14">
            <div className="flex items-center gap-2.5">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Upload className="size-4" />
              </div>
              <div className="min-w-0">
                <DialogTitle className="font-fraunces text-lg text-ink">
                  Importer une sauvegarde
                </DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground">
                  Vérifiez les recettes avant d&apos;importer.
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          {backupReviewItems !== null ? (
            <ImportReviewPanel
              importKind="backup"
              items={backupReviewItems}
              existingMeals={meals}
              onItemsChange={setBackupReviewItems}
              onBack={() => setBackupReviewItems(null)}
              onCommitted={() => {
                setBackupReviewItems(null)
                router.refresh()
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  )
}

function MealCardItem({
  meal,
  isFamilyMode,
  isBigMeal,
  isTogglingBigMeal,
  onToggleBigMeal,
  onRequestDelete,
}: {
  meal: MealWithIngredients
  isFamilyMode: boolean
  isBigMeal: boolean
  isTogglingBigMeal: boolean
  onToggleBigMeal: (meal: MealWithIngredients, nextValue: boolean) => void
  onRequestDelete: (meal: MealWithIngredients) => void
}) {
  const [offsetX, setOffsetX] = useState(0)
  const [isSwiping, setIsSwiping] = useState(false)
  const touchStartRef = useRef<{ x: number; y: number } | null>(null)
  const longPressTimerRef = useRef<number | undefined>(undefined)
  const didLongPressRef = useRef(false)
  const isLeftover = isLeftoverMealName(meal.name)

  function handleTouchStart(e: React.TouchEvent) {
    const touch = e.touches[0]
    touchStartRef.current = { x: touch.clientX, y: touch.clientY }
    didLongPressRef.current = false
    setIsSwiping(false)

    window.clearTimeout(longPressTimerRef.current)
    longPressTimerRef.current = window.setTimeout(() => {
      didLongPressRef.current = true
      tapFeedback()
      onRequestDelete(meal)
    }, 500)
  }

  function handleTouchMove(e: React.TouchEvent) {
    if (!touchStartRef.current) return
    const touch = e.touches[0]
    const deltaX = touch.clientX - touchStartRef.current.x
    const deltaY = touch.clientY - touchStartRef.current.y

    if (Math.abs(deltaY) > Math.abs(deltaX) && !isSwiping) {
      window.clearTimeout(longPressTimerRef.current)
      return
    }

    if (Math.abs(deltaX) > 10) {
      window.clearTimeout(longPressTimerRef.current)
    }

    if (deltaX < 0) {
      setIsSwiping(true)
      setOffsetX(Math.max(deltaX, -100))
    }
  }

  function handleTouchEnd() {
    window.clearTimeout(longPressTimerRef.current)
    if (offsetX < -60) {
      tapFeedback()
      onRequestDelete(meal)
    }
    setOffsetX(0)
    setIsSwiping(false)
    touchStartRef.current = null
  }

  return (
    <div className="group relative h-full overflow-hidden rounded-2xl">
      {/* Fond rouge de suppression révélé au glissement */}
      <div
        className="absolute inset-y-0 right-0 flex w-24 items-center justify-center rounded-r-2xl bg-destructive text-xs font-semibold text-white transition-opacity"
        style={{ opacity: offsetX < -15 ? 1 : 0 }}
      >
        <div className="flex flex-col items-center gap-1">
          <Trash2 className="size-4.5" />
          <span>Supprimer</span>
        </div>
      </div>

      {/* Carte principale */}
      <div
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        style={{
          transform: `translateX(${offsetX}px)`,
          transition: isSwiping ? "none" : "transform 200ms ease-out",
        }}
        className="relative z-10 flex h-full flex-col select-none rounded-2xl border border-line/70 bg-surface shadow-2xs transition-all hover:border-line hover:bg-surface/90 hover:shadow-xs"
      >
        <Link
          href={`/idees/${meal.id}`}
          onClick={(e) => {
            if (didLongPressRef.current || offsetX !== 0) {
              e.preventDefault()
            }
          }}
          className={cn(
            "tap-press flex min-h-0 flex-1 flex-col justify-between p-3.5 sm:p-4",
            !isLeftover && "pb-2.5 sm:pb-2.5"
          )}
        >
          <div>
            <div className="flex items-start justify-between gap-2">
              <p className="line-clamp-2 break-words font-fraunces text-lg font-bold tracking-tight text-ink transition-colors group-hover:text-primary sm:text-xl">
                {meal.name}
              </p>
              {isFamilyMode ? (
                meal.createdByName ? (
                  <span className="shrink-0 rounded-full bg-muted/80 px-2 py-0.5 text-[10px] font-bold tracking-wider text-muted-foreground uppercase">
                    {meal.createdByName}
                  </span>
                ) : meal.origin === "ai" ? (
                  <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold tracking-wider text-primary uppercase">
                    IA
                  </span>
                ) : null
              ) : null}
            </div>
            {meal.ingredients.length === 0 ? (
              <span className="mt-1.5 inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                <AlertCircle className="size-3 shrink-0" />
                <span>Sans ingrédients</span>
              </span>
            ) : (
              <p className="mt-1 text-xs font-medium text-muted-foreground sm:text-sm">
                {ingredientCountLabel(meal.ingredients.length)}
              </p>
            )}
          </div>
        </Link>

        {!isLeftover ? (
          <div
            className="flex items-center justify-between gap-2 border-t border-line/50 px-3.5 py-2 sm:px-4"
            onTouchStart={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              aria-pressed={isBigMeal}
              aria-label={
                isBigMeal
                  ? `Retirer « ${meal.name} » des gros plats`
                  : `Marquer « ${meal.name} » comme gros plat`
              }
              disabled={isTogglingBigMeal}
              onClick={() => onToggleBigMeal(meal, !isBigMeal)}
              className={cn(
                "tap-press inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors",
                isBigMeal
                  ? "border-primary/40 bg-primary/12 text-primary shadow-2xs"
                  : "border-line/80 bg-bg/50 text-muted-foreground hover:border-primary/30 hover:bg-primary/5 hover:text-ink"
              )}
            >
              {isTogglingBigMeal ? (
                <Loader2 className="size-3.5 shrink-0 animate-spin" />
              ) : (
                <span
                  aria-hidden="true"
                  className={isBigMeal ? "" : "opacity-65 grayscale"}
                >
                  🍲
                </span>
              )}
              <span>Gros plat</span>
              {isBigMeal ? (
                <Check className="size-3.5 shrink-0" aria-hidden="true" />
              ) : null}
            </button>
            {isBigMeal ? (
              <span className="truncate text-[11px] font-medium text-muted-foreground">
                + reste auto
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
