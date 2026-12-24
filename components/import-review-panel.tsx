"use client"

import { useMemo, useRef, useState } from "react"
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Link2,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Unlink2,
  X,
} from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { DuplicateConflictCard } from "@/components/duplicate-conflict-card"
import { generateBasicRecipesAction } from "@/lib/actions/ai"
import { commitReviewedIdeasAction } from "@/lib/actions/meals"
import type { GeneratedDishRecipe } from "@/lib/ai/recipe-generator"
import {
  buildImportCommitPlan,
  clearDecisionsForItemIds,
  countUnresolvedConflicts,
  detectImportConflicts,
  getEffectiveReviewStep,
  pruneDecisionsForItems,
  reuniteReviewItems,
  splitReunitedItem,
  type CatalogDecision,
  type ImportConflict,
  type ImportDecisions,
  type IntraScanDecision,
  type ReviewDraftItem,
  type ReviewIngredient,
  type ReviewStep,
} from "@/lib/domain/import-review"
import type { MealWithIngredients } from "@/lib/domain/meals"
import { actionErrorMessage } from "@/lib/errors"
import { normalizeName } from "@/lib/ingredients"
import { cn } from "@/lib/utils"

function isCatalogDecision(value: unknown): value is CatalogDecision {
  return (
    value === "keep_existing" ||
    value === "replace_existing" ||
    value === "keep_both"
  )
}

function isIntraScanDecision(value: unknown): value is IntraScanDecision {
  return (
    value === "keep_first" ||
    value === "replace_with_second" ||
    value === "keep_both"
  )
}

function isConflictResolved(
  conflict: ImportConflict,
  decisions: ImportDecisions
): boolean {
  const decision = decisions[conflict.key]
  return conflict.kind === "intra_scan"
    ? isIntraScanDecision(decision)
    : isCatalogDecision(decision)
}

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

type RenderBlock =
  | {
      kind: "group"
      groupId: string
      groupLabel: string
      items: ReviewDraftItem[]
    }
  | {
      kind: "single"
      item: ReviewDraftItem
    }

function isCompoundBlock(block: RenderBlock): boolean {
  if (block.kind === "group") return true
  return (
    Boolean(block.item.sourceGroupId) &&
    Boolean(block.item.mergedFrom && block.item.mergedFrom.length > 0)
  )
}

export type ImportReviewPanelProps = {
  importKind?: "planning" | "recipe" | "backup"
  items: ReviewDraftItem[]
  existingMeals: MealWithIngredients[]
  fallbackNotice?: string | null
  transcribedText?: string
  onItemsChange: (next: ReviewDraftItem[]) => void
  onReExtractText?: (text: string) => Promise<void> | void
  onBack: () => void
  onCommitted: (meals: MealWithIngredients[]) => void
  isReExtracting?: boolean
}

export function ImportReviewPanel({
  importKind = "planning",
  items,
  existingMeals,
  fallbackNotice,
  transcribedText,
  onItemsChange,
  onReExtractText,
  onBack,
  onCommitted,
  isReExtracting = false,
}: ImportReviewPanelProps) {
  const [step, setStep] = useState<ReviewStep>("reunite_and_edit")
  const [decisions, setDecisions] = useState<ImportDecisions>({})
  const [regeneratingIds, setRegeneratingIds] = useState<Set<string>>(
    () => new Set()
  )
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set())
  const [newIngredients, setNewIngredients] = useState<
    Record<string, { name: string; qty: string }>
  >({})
  const [showTranscribedText, setShowTranscribedText] = useState(false)
  const [draftTranscribedText, setDraftTranscribedText] = useState<
    string | null
  >(null)
  const [isCommitting, setIsCommitting] = useState(false)

  const editableTranscribedText = draftTranscribedText ?? transcribedText ?? ""

  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const conflictSectionRef = useRef<HTMLDivElement | null>(null)
  const conflictCardRefs = useRef<Record<string, HTMLDivElement | null>>({})

  const itemsById = useMemo(() => {
    const map = new Map<string, ReviewDraftItem>()
    for (const item of items) {
      map.set(item.id, item)
    }
    return map
  }, [items])

  const conflicts = useMemo(
    () => detectImportConflicts(items, existingMeals, decisions),
    [items, existingMeals, decisions]
  )

  const effectiveStep = getEffectiveReviewStep(step, conflicts.length)

  const unresolvedCount = useMemo(
    () => countUnresolvedConflicts(conflicts, decisions),
    [conflicts, decisions]
  )

  const commitPlan = useMemo(() => {
    if (unresolvedCount > 0) return null
    return buildImportCommitPlan(items, conflicts, decisions)
  }, [unresolvedCount, items, conflicts, decisions])

  const includedCount = useMemo(
    () => items.filter((item) => item.included).length,
    [items]
  )

  const hasAutoMergedExactDuplicates = useMemo(
    () => items.some((item) => item.occurrences > 1),
    [items]
  )

  const { compoundBlocks, otherBlocks } = useMemo(() => {
    const groupCounts = new Map<string, number>()
    for (const item of items) {
      if (item.sourceGroupId) {
        groupCounts.set(
          item.sourceGroupId,
          (groupCounts.get(item.sourceGroupId) ?? 0) + 1
        )
      }
    }

    const seenGroups = new Set<string>()
    const blocks: RenderBlock[] = []

    for (const item of items) {
      const groupId = item.sourceGroupId
      if (groupId && (groupCounts.get(groupId) ?? 0) >= 2) {
        if (seenGroups.has(groupId)) continue
        seenGroups.add(groupId)
        const groupItems = items.filter(
          (candidate) => candidate.sourceGroupId === groupId
        )
        const groupLabel =
          groupItems.find((candidate) => candidate.sourceGroupLabel?.trim())
            ?.sourceGroupLabel ??
          groupItems.map((candidate) => candidate.title).join(" / ")
        blocks.push({
          kind: "group",
          groupId,
          groupLabel,
          items: groupItems,
        })
      } else {
        blocks.push({ kind: "single", item })
      }
    }

    const compound: RenderBlock[] = []
    const other: RenderBlock[] = []
    for (const block of blocks) {
      if (isCompoundBlock(block)) {
        compound.push(block)
      } else {
        other.push(block)
      }
    }

    return { compoundBlocks: compound, otherBlocks: other }
  }, [items])

  function goToStep(nextStep: ReviewStep) {
    setStep(nextStep)
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" })
  }

  function scrollToFirstUnresolved() {
    const firstUnresolved = conflicts.find(
      (conflict) => !isConflictResolved(conflict, decisions)
    )
    if (firstUnresolved) {
      const node = conflictCardRefs.current[firstUnresolved.key]
      if (node) {
        node.scrollIntoView({ behavior: "smooth", block: "center" })
        return
      }
    }
    conflictSectionRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    })
  }

  function toggleIncluded(itemId: string) {
    onItemsChange(
      items.map((item) =>
        item.id === itemId ? { ...item, included: !item.included } : item
      )
    )
  }

  function selectAll() {
    onItemsChange(items.map((item) => ({ ...item, included: true })))
  }

  function deselectAll() {
    onItemsChange(items.map((item) => ({ ...item, included: false })))
  }

  function toggleExpanded(itemId: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(itemId)) next.delete(itemId)
      else next.add(itemId)
      return next
    })
  }

  function updateItemTitle(itemId: string, title: string) {
    setDecisions((prev) => clearDecisionsForItemIds([itemId], prev))
    onItemsChange(
      items.map((item) => (item.id === itemId ? { ...item, title } : item))
    )
  }

  function updateItemIngredient(
    itemId: string,
    ingIdx: number,
    patch: Partial<ReviewIngredient>
  ) {
    onItemsChange(
      items.map((item) => {
        if (item.id !== itemId) return item
        const updatedIngredients = item.ingredients.map((ing, idx) =>
          idx === ingIdx ? { ...ing, ...patch } : ing
        )
        return { ...item, ingredients: updatedIngredients }
      })
    )
  }

  function removeItemIngredient(itemId: string, ingIdx: number) {
    onItemsChange(
      items.map((item) => {
        if (item.id !== itemId) return item
        const updatedIngredients = item.ingredients.filter(
          (_, idx) => idx !== ingIdx
        )
        return {
          ...item,
          ingredients: updatedIngredients,
          recipeSource:
            updatedIngredients.length === 0 ? "none" : item.recipeSource,
        }
      })
    )
  }

  function addItemIngredient(itemId: string) {
    const draft = newIngredients[itemId]
    const cleanName = draft?.name.trim() ?? ""
    if (!cleanName) return
    const cleanQty = draft?.qty.trim() ?? ""

    const entry: ReviewIngredient = cleanQty
      ? { name: cleanName, quantity: cleanQty }
      : { name: cleanName }

    onItemsChange(
      items.map((item) => {
        if (item.id !== itemId) return item
        return {
          ...item,
          ingredients: [...item.ingredients, entry],
          recipeSource:
            item.recipeSource === "none" ? "default" : item.recipeSource,
        }
      })
    )
    setNewIngredients((prev) => ({
      ...prev,
      [itemId]: { name: "", qty: "" },
    }))
  }

  function handleReunite(itemIds: string[]) {
    if (itemIds.length < 2) return
    try {
      const result = reuniteReviewItems(items, itemIds)
      setDecisions((prev) => pruneDecisionsForItems(result.items, prev))
      onItemsChange(result.items)
      toast.success("Plats réunis en une seule idée")
    } catch (err) {
      toast.error(actionErrorMessage(err))
    }
  }

  function handleSplit(mergedItemId: string) {
    const next = splitReunitedItem(items, mergedItemId)
    setDecisions((prev) => pruneDecisionsForItems(next, prev))
    onItemsChange(next)
    toast.success("Plats séparés à nouveau")
  }

  async function handleRegenerateRecipe(item: ReviewDraftItem) {
    const trimmedTitle = item.title.trim()
    if (!trimmedTitle || regeneratingIds.has(item.id)) return

    setRegeneratingIds((prev) => {
      const next = new Set(prev)
      next.add(item.id)
      return next
    })

    try {
      const res = await generateBasicRecipesAction([trimmedTitle])
      const generated = findGeneratedRecipe(res.recipes, trimmedTitle)
      if (!generated || generated.ingredients.length === 0) {
        toast.info(
          "Aucune recette basique trouvée pour ce plat. Ajoutez vos ingrédients manuellement."
        )
        return
      }

      const nextIngredients: ReviewIngredient[] = generated.ingredients.map(
        (ing) =>
          ing.quantity !== undefined
            ? { name: ing.name, quantity: ing.quantity }
            : { name: ing.name }
      )

      onItemsChange(
        items.map((current) =>
          current.id === item.id
            ? {
                ...current,
                ingredients: nextIngredients,
                recipeSource: generated.recipeSource,
              }
            : current
        )
      )

      toast.success(
        generated.recipeSource === "ai"
          ? `Recette basique IA générée pour « ${trimmedTitle} »`
          : `Recette par défaut appliquée pour « ${trimmedTitle} »`
      )
    } catch (err) {
      toast.error(actionErrorMessage(err))
    } finally {
      setRegeneratingIds((prev) => {
        const next = new Set(prev)
        next.delete(item.id)
        return next
      })
    }
  }

  async function handleCommit() {
    if (!commitPlan || unresolvedCount > 0 || isCommitting) return
    const totalToPersist =
      commitPlan.toCreate.length + commitPlan.toUpdate.length
    if (totalToPersist === 0) {
      toast.info("Aucun plat à enregistrer.")
      return
    }

    setIsCommitting(true)
    try {
      const res = await commitReviewedIdeasAction({
        toCreate: commitPlan.toCreate,
        toUpdate: commitPlan.toUpdate,
      })
      const parts: string[] = []
      if (res.createdCount > 0) {
        parts.push(
          `${res.createdCount} nouvelle${res.createdCount > 1 ? "s" : ""} idée${res.createdCount > 1 ? "s" : ""} ajoutée${res.createdCount > 1 ? "s" : ""}`
        )
      }
      if (res.updatedCount > 0) {
        parts.push(
          `${res.updatedCount} recette${res.updatedCount > 1 ? "s" : ""} mise${res.updatedCount > 1 ? "s" : ""} à jour`
        )
      }
      toast.success(
        parts.length > 0 ? parts.join(" · ") : "Idées enregistrées !"
      )
      onCommitted(res.meals)
    } catch (err) {
      toast.error(actionErrorMessage(err))
    } finally {
      setIsCommitting(false)
    }
  }

  function renderRecipeBadge(item: ReviewDraftItem) {
    const count = item.ingredients.length
    if (count === 0) {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">
          <AlertCircle className="size-3" />
          <span className="sm:hidden">Vide</span>
          <span className="hidden sm:inline">Sans ingrédients</span>
        </span>
      )
    }
    if (item.recipeSource === "ai") {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
          <Sparkles className="size-3" />
          <span className="sm:hidden">IA ({count})</span>
          <span className="hidden sm:inline">Recette IA ({count})</span>
        </span>
      )
    }
    if (item.recipeSource === "extracted") {
      return (
        <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-ink">
          <span className="sm:hidden">Extraite ({count})</span>
          <span className="hidden sm:inline">Recette extraite ({count})</span>
        </span>
      )
    }
    return (
      <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
        <span className="sm:hidden">Défaut ({count})</span>
        <span className="hidden sm:inline">Recette par défaut ({count})</span>
      </span>
    )
  }

  function renderItemRow(item: ReviewDraftItem) {
    const isExpanded = expandedIds.has(item.id)
    const isRegenerating = regeneratingIds.has(item.id)
    const currentNew = newIngredients[item.id] ?? { name: "", qty: "" }
    const otherItems = items.filter((other) => other.id !== item.id)

    return (
      <div
        key={item.id}
        className={cn(
          "flex flex-col rounded-xl border transition-all",
          item.included
            ? "border-line bg-surface shadow-2xs"
            : "border-line/50 bg-bg/50 opacity-65"
        )}
      >
        {/* Ligne 1 : checkbox + titre éditable */}
        <div className="flex items-center gap-2 p-2.5 sm:gap-2.5">
          <button
            type="button"
            onClick={() => toggleIncluded(item.id)}
            aria-label={
              item.included
                ? `Exclure ${item.title}`
                : `Inclure ${item.title}`
            }
            aria-pressed={item.included}
            className="tap-press flex size-10 shrink-0 items-center justify-center rounded-lg hover:bg-muted/60"
          >
            <span
              className={cn(
                "flex size-5 items-center justify-center rounded-md border transition-colors",
                item.included
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-line bg-bg text-transparent"
              )}
            >
              <Check className="size-3.5 stroke-[3]" />
            </span>
          </button>

          <Input
            value={item.title}
            maxLength={80}
            onChange={(e) => updateItemTitle(item.id, e.target.value)}
            placeholder="Nom du plat"
            aria-label={`Nom du plat ${item.title}`}
            className="min-h-10 min-w-0 flex-1 rounded-lg border-line/80 bg-bg/50 font-fraunces text-sm font-semibold text-ink"
          />
        </div>

        {/* Ligne 2 : badges + actions */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-line/50 px-2.5 py-2">
          <div className="flex items-center gap-1.5">
            {item.occurrences > 1 ? (
              <span
                title={`Détecté ${item.occurrences} fois dans ce planning`}
                className="inline-flex items-center rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[11px] font-bold text-primary"
              >
                ×{item.occurrences}
              </span>
            ) : null}
            {renderRecipeBadge(item)}
          </div>

          <div className="flex items-center gap-1 sm:gap-1.5">
            {item.mergedFrom && item.mergedFrom.length > 0 ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="tap-press min-h-9 gap-1 rounded-lg border-line bg-bg px-2 text-xs text-ink"
                onClick={() => handleSplit(item.id)}
                aria-label="Séparer les plats"
                title="Séparer"
              >
                <Unlink2 className="size-3.5" />
                <span className="hidden sm:inline">Séparer</span>
              </Button>
            ) : null}

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="tap-press min-h-9 gap-1 rounded-lg border-line bg-bg px-2 text-xs text-ink"
              onClick={() => handleRegenerateRecipe(item)}
              disabled={isRegenerating || !item.title.trim()}
              aria-label="Régénérer la recette"
              title="Régénérer une recette basique pour ce plat"
            >
              {isRegenerating ? (
                <Loader2 className="size-3.5 animate-spin text-primary" />
              ) : (
                <Sparkles className="size-3.5 text-primary" />
              )}
              <span className="hidden sm:inline">Régénérer</span>
            </Button>

            {otherItems.length > 0 ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="tap-press min-h-9 gap-1 rounded-lg border-line bg-bg px-2 text-xs text-ink"
                  >
                    <Link2 className="size-3.5 text-muted-foreground" />
                    <span>Réunir</span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="max-h-56 w-60 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-lg"
                >
                  {otherItems.map((other) => (
                    <DropdownMenuItem
                      key={other.id}
                      onClick={() => handleReunite([item.id, other.id])}
                      className="cursor-pointer rounded-lg px-2.5 py-2 text-xs font-medium"
                    >
                      <span className="truncate">{other.title}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="tap-press min-h-9 gap-1 rounded-lg border-line bg-bg px-2 text-xs text-ink"
              onClick={() => toggleExpanded(item.id)}
              aria-expanded={isExpanded}
            >
              <span className="sm:hidden">
                Ingr. ({item.ingredients.length})
              </span>
              <span className="hidden sm:inline">Ingrédients</span>
              {isExpanded ? (
                <ChevronUp className="size-3.5" />
              ) : (
                <ChevronDown className="size-3.5" />
              )}
            </Button>
          </div>
        </div>

        {/* Accordéon déroulé : édition inline des ingrédients */}
        {isExpanded ? (
          <div className="border-t border-line/60 bg-bg/60 p-3 text-xs">
            <div className="mb-2 flex items-center justify-between text-[11px] text-muted-foreground">
              <span>Ingrédients ({item.ingredients.length})</span>
            </div>

            <div className="flex max-h-44 flex-col gap-1.5 overflow-y-auto pr-0.5">
              {item.ingredients.length === 0 ? (
                <p className="py-2 text-center text-xs italic text-muted-foreground">
                  Aucun ingrédient. Ajoutez-en un ci-dessous ou cliquez sur
                  Régénérer.
                </p>
              ) : (
                item.ingredients.map((ing, ingIdx) => (
                  <div
                    key={`${item.id}-ing-${ingIdx}`}
                    className="flex items-center gap-1.5 rounded-lg border border-line/60 bg-surface px-2 py-1"
                  >
                    <Input
                      value={ing.quantity ?? ""}
                      placeholder="Qté"
                      aria-label="Quantité"
                      onChange={(e) =>
                        updateItemIngredient(item.id, ingIdx, {
                          quantity: e.target.value || undefined,
                        })
                      }
                      className="h-8 w-16 shrink-0 font-mono text-xs sm:w-20"
                    />
                    <Input
                      value={ing.name}
                      placeholder="Ingrédient"
                      aria-label="Nom de l'ingrédient"
                      onChange={(e) =>
                        updateItemIngredient(item.id, ingIdx, {
                          name: e.target.value,
                        })
                      }
                      className="h-8 min-w-0 flex-1 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => removeItemIngredient(item.id, ingIdx)}
                      aria-label={`Supprimer ${ing.name}`}
                      className="tap-press inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>

            {/* Ajout rapide */}
            <div className="mt-2 flex items-center gap-1.5 pt-1">
              <Input
                value={currentNew.qty}
                onChange={(e) =>
                  setNewIngredients((prev) => ({
                    ...prev,
                    [item.id]: { ...currentNew, qty: e.target.value },
                  }))
                }
                placeholder="Qté"
                aria-label="Nouvelle quantité"
                className="h-9 w-16 shrink-0 bg-surface text-xs sm:w-20"
              />
              <Input
                value={currentNew.name}
                onChange={(e) =>
                  setNewIngredients((prev) => ({
                    ...prev,
                    [item.id]: { ...currentNew, name: e.target.value },
                  }))
                }
                placeholder="Ajouter un ingrédient..."
                aria-label="Nouvel ingrédient"
                className="h-9 min-w-0 flex-1 bg-surface text-xs"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault()
                    addItemIngredient(item.id)
                  }
                }}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="tap-press h-9 shrink-0 rounded-lg bg-surface px-2.5 text-xs"
                onClick={() => addItemIngredient(item.id)}
                disabled={!currentNew.name.trim()}
              >
                <Plus className="size-3.5 sm:mr-1" />
                <span className="hidden sm:inline">Ajouter</span>
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    )
  }

  function renderBlock(block: RenderBlock) {
    if (block.kind === "single") {
      return renderItemRow(block.item)
    }

    const groupIds = block.items.map((entry) => entry.id)
    return (
      <div
        key={`group-${block.groupId}`}
        className="flex flex-col gap-2 rounded-2xl border border-primary/25 bg-surface/90 p-2.5 shadow-2xs sm:p-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <span className="min-w-0 break-words text-xs font-medium text-muted-foreground">
            Ligne papier :{" "}
            <strong className="font-semibold text-ink">
              « {block.groupLabel} »
            </strong>
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="tap-press min-h-9 shrink-0 gap-1.5 rounded-lg border-primary/30 bg-primary/10 px-2.5 text-xs font-semibold text-primary hover:bg-primary/15"
            onClick={() => handleReunite(groupIds)}
          >
            <Link2 className="size-3.5" />
            <span>Réunir en 1 plat</span>
          </Button>
        </div>

        <div className="flex flex-col gap-2">
          {block.items.map((groupItem) => renderItemRow(groupItem))}
        </div>
      </div>
    )
  }

  const totalToPersist = commitPlan
    ? commitPlan.toCreate.length + commitPlan.toUpdate.length
    : 0

  const summaryParts: string[] = []
  if (commitPlan) {
    if (commitPlan.toCreate.length > 0) {
      summaryParts.push(
        `${commitPlan.toCreate.length} nouvelle${commitPlan.toCreate.length > 1 ? "s" : ""} idée${commitPlan.toCreate.length > 1 ? "s" : ""}`
      )
    }
    if (commitPlan.toUpdate.length > 0) {
      summaryParts.push(
        `${commitPlan.toUpdate.length} recette${commitPlan.toUpdate.length > 1 ? "s" : ""} remplacée${commitPlan.toUpdate.length > 1 ? "s" : ""}`
      )
    }
  }

  const otherSectionHeading =
    importKind === "recipe"
      ? "Recettes extraites"
      : importKind === "backup"
        ? "Recettes de la sauvegarde"
        : "Idées & recettes basiques"

  const incomingSourceLabel =
    importKind === "backup"
      ? "Dans la sauvegarde"
      : importKind === "recipe"
        ? "Dans cet import"
        : "Dans ce scan"

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Indicateur 2 étapes (uniquement quand des doublons existent) */}
      {conflicts.length > 0 ? (
        <nav
          aria-label="Étapes de vérification"
          className="shrink-0 border-b border-line/70 bg-bg/70 px-4 py-2 sm:px-6"
        >
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => goToStep("reunite_and_edit")}
              aria-current={
                effectiveStep === "reunite_and_edit" ? "step" : undefined
              }
              className={cn(
                "tap-press flex min-h-10 items-center justify-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs transition-colors",
                effectiveStep === "reunite_and_edit"
                  ? "border-primary/40 bg-primary/10 font-semibold text-primary shadow-2xs"
                  : "border-line bg-surface font-medium text-ink hover:bg-muted/60"
              )}
            >
              {effectiveStep === "resolve_conflicts" ? (
                <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                  <Check className="size-2.5 stroke-[3]" />
                </span>
              ) : null}
              <span className="truncate">1. Réunir &amp; ajuster</span>
            </button>

            <button
              type="button"
              onClick={() => goToStep("resolve_conflicts")}
              aria-current={
                effectiveStep === "resolve_conflicts" ? "step" : undefined
              }
              className={cn(
                "tap-press flex min-h-10 items-center justify-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs transition-colors",
                effectiveStep === "resolve_conflicts"
                  ? "border-primary/40 bg-primary/10 font-semibold text-primary shadow-2xs"
                  : "border-line bg-surface font-medium text-muted-foreground hover:bg-muted/60 hover:text-ink"
              )}
            >
              <span className="truncate">2. Doublons ({conflicts.length})</span>
            </button>
          </div>
        </nav>
      ) : null}

      <div
        ref={scrollContainerRef}
        className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto overscroll-contain px-4 py-3.5 sm:px-6"
      >
        {effectiveStep === "reunite_and_edit" ? (
          <>
            {/* Barre de résumé supérieure */}
            <div className="flex flex-col gap-1.5 rounded-xl border border-line bg-bg/80 px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                    <Check className="size-3" />
                  </span>
                  <span className="whitespace-nowrap text-xs font-semibold text-ink">
                    {includedCount}/{items.length} incluse
                    {includedCount > 1 ? "s" : ""}
                  </span>
                </div>

                <div className="flex items-center gap-1 rounded-lg border border-line/60 bg-surface/80 p-0.5">
                  {includedCount === items.length ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 whitespace-nowrap px-2 text-xs text-muted-foreground hover:text-ink"
                      onClick={deselectAll}
                    >
                      Tout décocher
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 whitespace-nowrap px-2 text-xs text-muted-foreground hover:text-ink"
                      onClick={selectAll}
                    >
                      Tout cocher
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 gap-1 whitespace-nowrap px-2 text-xs text-muted-foreground hover:text-ink"
                    onClick={onBack}
                  >
                    <RotateCcw className="size-3 shrink-0" />
                    <span>Refaire</span>
                  </Button>
                </div>
              </div>

              {hasAutoMergedExactDuplicates ? (
                <p className="hidden text-[11px] leading-snug text-muted-foreground sm:block">
                  Doublons exacts regroupés automatiquement (badge ×N).
                </p>
              ) : null}
            </div>

            {/* Conseil étape 1 quand il y a au moins 2 plats et des doublons */}
            {items.length >= 2 && conflicts.length > 0 ? (
              <div className="hidden items-start gap-2 rounded-xl border border-primary/25 bg-primary/8 px-3 py-2 text-xs text-ink sm:flex">
                <Link2 className="mt-0.5 size-4 shrink-0 text-primary" />
                <span>
                  Réunissez d&apos;abord les plats d&apos;un même repas avant de
                  trancher les doublons.
                </span>
              </div>
            ) : null}

            {/* Bannière fallback IA éventuelle */}
            {fallbackNotice ? (
              <div className="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-900 dark:text-amber-200">
                <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>{fallbackNotice}</span>
              </div>
            ) : null}

            {/* Sous-section prioritaire : plats composés à réunir */}
            {compoundBlocks.length > 0 ? (
              <section
                aria-label="Plats composés à réunir"
                className="flex flex-col gap-2.5 rounded-2xl border border-primary/25 bg-primary/5 p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-1.5 font-fraunces text-base font-bold text-ink">
                    <Link2 className="size-4 text-primary" />
                    <span>Plats composés à réunir ?</span>
                  </h3>
                  <span className="hidden text-[11px] text-muted-foreground sm:inline">
                    Regroupez en 1 clic les accompagnements d&apos;un même repas
                  </span>
                </div>

                <div className="flex flex-col gap-2.5">
                  {compoundBlocks.map((block) => renderBlock(block))}
                </div>
              </section>
            ) : null}

            {/* Sous-section des autres plats */}
            {otherBlocks.length > 0 ? (
              <section
                aria-label={otherSectionHeading}
                className="flex flex-col gap-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-fraunces text-base font-bold text-ink">
                    {otherSectionHeading}
                  </h3>
                  <span className="hidden text-[11px] text-muted-foreground sm:inline">
                    Titres et ingrédients modifiables avant enregistrement
                  </span>
                </div>

                <div className="flex flex-col gap-2.5">
                  {otherBlocks.map((block) => renderBlock(block))}
                </div>
              </section>
            ) : null}

            {/* Éditeur pliable du texte OCR brut */}
            {transcribedText && onReExtractText ? (
              <div className="rounded-xl border border-line bg-bg/60 p-3 text-xs">
                <button
                  type="button"
                  onClick={() => setShowTranscribedText((prev) => !prev)}
                  className="flex min-h-9 w-full items-center justify-between gap-2 text-left text-xs font-medium text-ink hover:underline"
                >
                  <span className="flex items-center gap-1.5">
                    <Pencil className="size-3.5 text-muted-foreground" />
                    <span>
                      {showTranscribedText
                        ? "Masquer le texte retranscrit"
                        : "Corriger le texte brut reconnu (OCR)"}
                    </span>
                  </span>
                  {showTranscribedText ? (
                    <ChevronUp className="size-4 text-muted-foreground" />
                  ) : (
                    <ChevronDown className="size-4 text-muted-foreground" />
                  )}
                </button>

                {showTranscribedText ? (
                  <div className="mt-2.5 flex flex-col gap-2">
                    <Textarea
                      value={editableTranscribedText}
                      onChange={(e) => setDraftTranscribedText(e.target.value)}
                      rows={4}
                      className="bg-surface font-mono text-xs"
                      disabled={isReExtracting}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="min-h-10 w-fit gap-1.5 rounded-lg bg-surface text-xs"
                      disabled={isReExtracting || !editableTranscribedText.trim()}
                      onClick={async () => {
                        await onReExtractText(editableTranscribedText)
                        setDecisions((prev) =>
                          pruneDecisionsForItems([], prev)
                        )
                        setDraftTranscribedText(null)
                      }}
                    >
                      {isReExtracting ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <RotateCcw className="size-3.5" />
                      )}
                      <span>Ré-extraire depuis le texte corrigé</span>
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        ) : (
          /* Étape 2 : Résolution des doublons */
          <section
            ref={conflictSectionRef}
            aria-label="Doublons à trancher"
            className="flex flex-col gap-3"
          >
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-fraunces text-base font-bold text-ink">
                  Doublons à trancher ({conflicts.length - unresolvedCount}/
                  {conflicts.length})
                </h3>
                {unresolvedCount > 0 ? (
                  <span className="rounded-full border border-amber-500/35 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                    {unresolvedCount} restant{unresolvedCount > 1 ? "s" : ""}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-0.5 text-[11px] font-semibold text-primary">
                    <Check className="size-3" />
                    <span>Tous tranchés</span>
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => goToStep("reunite_and_edit")}
                className="w-fit text-left text-xs font-medium text-muted-foreground underline-offset-4 hover:text-ink hover:underline"
              >
                ← Modifier ou réunir les plats
              </button>
            </div>

            <div className="flex flex-col gap-3">
              {conflicts.map((conflict) => {
                if (conflict.kind === "catalog") {
                  const incoming = itemsById.get(conflict.itemId)
                  if (!incoming) return null
                  const rawDecision = decisions[conflict.key]
                  const selected = isCatalogDecision(rawDecision)
                    ? rawDecision
                    : undefined

                  return (
                    <div
                      key={conflict.key}
                      ref={(node) => {
                        conflictCardRefs.current[conflict.key] = node
                      }}
                    >
                      <DuplicateConflictCard<CatalogDecision>
                        contextLabel="Doublon avec votre carnet"
                        leftLabel="Dans votre carnet"
                        leftTitle={conflict.existingMeal.name}
                        leftIngredients={conflict.existingMeal.ingredients}
                        rightLabel={incomingSourceLabel}
                        rightTitle={incoming.title}
                        rightIngredients={incoming.ingredients}
                        selected={selected}
                        onSelect={(value) =>
                          setDecisions((prev) => ({
                            ...prev,
                            [conflict.key]: value,
                          }))
                        }
                        options={[
                          {
                            value: "keep_existing",
                            label: "Garder l'existant",
                            icon: (
                              <ShieldCheck className="size-4 text-primary" />
                            ),
                          },
                          {
                            value: "replace_existing",
                            label: "Remplacer la recette",
                            icon: <RefreshCw className="size-4 text-primary" />,
                          },
                          {
                            value: "keep_both",
                            label: "Garder les deux",
                            icon: (
                              <Copy className="size-4 text-muted-foreground" />
                            ),
                          },
                        ]}
                      />
                    </div>
                  )
                }

                const first = itemsById.get(conflict.firstItemId)
                const second = itemsById.get(conflict.secondItemId)
                if (!first || !second) return null
                const rawDecision = decisions[conflict.key]
                const selected = isIntraScanDecision(rawDecision)
                  ? rawDecision
                  : undefined

                return (
                  <div
                    key={conflict.key}
                    ref={(node) => {
                      conflictCardRefs.current[conflict.key] = node
                    }}
                  >
                    <DuplicateConflictCard<IntraScanDecision>
                      contextLabel="Doublon dans cet import"
                      leftLabel="1er plat détecté"
                      leftTitle={first.title}
                      leftIngredients={first.ingredients}
                      rightLabel="2e plat détecté"
                      rightTitle={second.title}
                      rightIngredients={second.ingredients}
                      selected={selected}
                      onSelect={(value) =>
                        setDecisions((prev) => ({
                          ...prev,
                          [conflict.key]: value,
                        }))
                      }
                      options={[
                        {
                          value: "keep_first",
                          label: `Garder « ${first.title} »`,
                          icon: <ShieldCheck className="size-4 text-primary" />,
                        },
                        {
                          value: "replace_with_second",
                          label: `Remplacer par « ${second.title} »`,
                          icon: <RefreshCw className="size-4 text-primary" />,
                        },
                        {
                          value: "keep_both",
                          label: "Garder les deux",
                          icon: (
                            <Copy className="size-4 text-muted-foreground" />
                          ),
                        },
                      ]}
                    />
                  </div>
                )
              })}
            </div>
          </section>
        )}
      </div>

      {/* Pied de page fixe */}
      <div className="shrink-0 flex flex-col gap-2 border-t border-line bg-surface px-4 py-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:py-3">
        {effectiveStep === "reunite_and_edit" ? (
          conflicts.length > 0 ? (
            <>
              <p className="truncate text-center text-[11px] font-medium text-amber-800 dark:text-amber-300 sm:text-left">
                {conflicts.length} doublon{conflicts.length > 1 ? "s" : ""}{" "}
                détecté{conflicts.length > 1 ? "s" : ""} — à trancher à
                l&apos;étape suivante
              </p>

              <div className="flex items-center gap-2 sm:justify-end">
                <Button
                  type="button"
                  variant="outline"
                  className="tap-press min-h-11 shrink-0 rounded-xl px-3.5"
                  onClick={onBack}
                >
                  Retour
                </Button>
                <Button
                  type="button"
                  className="tap-press min-h-11 flex-1 gap-1.5 rounded-xl px-4 sm:flex-initial"
                  onClick={() => goToStep("resolve_conflicts")}
                  disabled={includedCount === 0}
                >
                  <span className="sm:hidden">
                    Doublons ({conflicts.length})
                  </span>
                  <span className="hidden sm:inline">
                    Continuer vers les doublons ({conflicts.length})
                  </span>
                  <ArrowRight className="size-4 shrink-0" />
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="truncate text-center text-[11px] text-muted-foreground sm:text-left">
                {summaryParts.length > 0
                  ? `Prêt à enregistrer : ${summaryParts.join(" · ")}`
                  : "Aucun plat sélectionné à enregistrer."}
              </p>

              <div className="flex items-center gap-2 sm:justify-end">
                <Button
                  type="button"
                  variant="outline"
                  className="tap-press min-h-11 shrink-0 rounded-xl px-3.5"
                  onClick={onBack}
                  disabled={isCommitting}
                >
                  Retour
                </Button>
                <Button
                  type="button"
                  className="tap-press min-h-11 flex-1 gap-1.5 rounded-xl px-4 sm:flex-initial"
                  onClick={handleCommit}
                  disabled={isCommitting || totalToPersist === 0}
                >
                  {isCommitting ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Check className="size-4" />
                  )}
                  <span className="sm:hidden">
                    Enregistrer
                    {totalToPersist > 0 ? ` (${totalToPersist})` : ""}
                  </span>
                  <span className="hidden sm:inline">
                    Enregistrer dans mes idées
                  </span>
                </Button>
              </div>
            </>
          )
        ) : (
          <>
            {unresolvedCount > 0 ? (
              <button
                type="button"
                onClick={scrollToFirstUnresolved}
                className="tap-press flex min-h-8 w-full items-center justify-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-amber-900 transition-colors hover:bg-amber-500/20 dark:text-amber-200"
              >
                <AlertCircle className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>
                  {unresolvedCount === 1
                    ? "1 doublon à trancher · Voir ↑"
                    : `${unresolvedCount} doublons à trancher · Voir ↑`}
                </span>
              </button>
            ) : (
              <p className="truncate text-center text-[11px] text-muted-foreground sm:text-left">
                {summaryParts.length > 0
                  ? `Prêt à enregistrer : ${summaryParts.join(" · ")}`
                  : "Aucun plat sélectionné à enregistrer."}
              </p>
            )}

            <div className="flex items-center gap-2 sm:justify-end">
              <Button
                type="button"
                variant="outline"
                className="tap-press min-h-11 shrink-0 gap-1.5 rounded-xl px-3.5"
                onClick={() => goToStep("reunite_and_edit")}
                disabled={isCommitting}
              >
                <ArrowLeft className="size-4 shrink-0" />
                <span className="sm:hidden">Retour</span>
                <span className="hidden sm:inline">Retour aux plats</span>
              </Button>
              <Button
                type="button"
                className="tap-press min-h-11 flex-1 gap-1.5 rounded-xl px-4 sm:flex-initial"
                onClick={handleCommit}
                disabled={
                  unresolvedCount > 0 || isCommitting || totalToPersist === 0
                }
              >
                {isCommitting ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Check className="size-4" />
                )}
                <span className="sm:hidden">
                  Enregistrer
                  {totalToPersist > 0 && unresolvedCount === 0
                    ? ` (${totalToPersist})`
                    : ""}
                </span>
                <span className="hidden sm:inline">
                  Enregistrer dans mes idées
                </span>
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
