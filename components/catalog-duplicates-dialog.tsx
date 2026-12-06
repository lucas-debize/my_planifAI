"use client"

import { useMemo, useState } from "react"
import { CheckCircle2, Copy, Info, RefreshCw, ShieldCheck } from "lucide-react"
import { toast } from "sonner"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import {
  DuplicateConflictCard,
  type DuplicateConflictOption,
} from "@/components/duplicate-conflict-card"
import { mergeMealsAction } from "@/lib/actions/meals"
import { findCatalogDuplicatePairs } from "@/lib/domain/meal-similarity"
import type { MealWithIngredients } from "@/lib/domain/meals"
import { actionErrorMessage } from "@/lib/errors"

type CatalogMergeChoice = "keep_first" | "keep_second" | "keep_both"

export function CatalogDuplicatesDialog({
  open,
  onOpenChange,
  meals,
  onMerged,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  meals: MealWithIngredients[]
  onMerged: () => void
}) {
  const [removedMealIds, setRemovedMealIds] = useState<Set<string>>(
    () => new Set()
  )
  const [dismissedKeys, setDismissedKeys] = useState<Set<string>>(
    () => new Set()
  )
  const [busyOption, setBusyOption] = useState<CatalogMergeChoice | null>(null)

  const liveMeals = useMemo(
    () => meals.filter((meal) => !removedMealIds.has(meal.id)),
    [meals, removedMealIds]
  )

  function handleOpenChange(next: boolean) {
    if (!next) {
      setRemovedMealIds(new Set())
      setDismissedKeys(new Set())
      setBusyOption(null)
    }
    onOpenChange(next)
  }

  const pairs = useMemo(
    () => findCatalogDuplicatePairs(liveMeals, dismissedKeys),
    [liveMeals, dismissedKeys]
  )

  const currentPair = pairs[0] ?? null

  async function handleChoice(choice: CatalogMergeChoice) {
    if (!currentPair || busyOption !== null) return

    if (choice === "keep_both") {
      setDismissedKeys((prev) => {
        const next = new Set(prev)
        next.add(currentPair.key)
        return next
      })
      return
    }

    const keepMeal =
      choice === "keep_first" ? currentPair.first : currentPair.second
    const discardMeal =
      choice === "keep_first" ? currentPair.second : currentPair.first

    setBusyOption(choice)
    try {
      const res = await mergeMealsAction({
        keepMealId: keepMeal.id,
        discardMealId: discardMeal.id,
      })
      setRemovedMealIds((prev) => {
        const next = new Set(prev)
        next.add(discardMeal.id)
        return next
      })
      const slotNote =
        res.reassignedSlotsCount > 0
          ? ` (${res.reassignedSlotsCount} créneau${res.reassignedSlotsCount > 1 ? "x" : ""} de planning réaffecté${res.reassignedSlotsCount > 1 ? "s" : ""})`
          : ""
      toast.success(`Plat « ${keepMeal.name} » conservé${slotNote}`)
      onMerged()
    } catch (err) {
      toast.error(actionErrorMessage(err))
    } finally {
      setBusyOption(null)
    }
  }

  const options: readonly DuplicateConflictOption<CatalogMergeChoice>[] =
    currentPair
      ? [
          {
            value: "keep_first",
            label: `Même plat, garder « ${currentPair.first.name} »`,
            description: `Supprime « ${currentPair.second.name} » et réaffecte ses créneaux`,
            icon: <ShieldCheck className="size-4 text-primary" />,
          },
          {
            value: "keep_second",
            label: `Même plat, remplacer par « ${currentPair.second.name} »`,
            description: `Supprime « ${currentPair.first.name} » et réaffecte ses créneaux`,
            icon: <RefreshCw className="size-4 text-primary" />,
          },
          {
            value: "keep_both",
            label: "Plats différents, garder les deux",
            description: "Conserve les deux plats séparément dans le carnet",
            icon: <Copy className="size-4 text-muted-foreground" />,
          },
        ]
      : []

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent mobileLayout="fullscreen" className="sm:max-w-2xl">
        <DialogHeader className="shrink-0 border-b border-line bg-surface px-4 pb-3 pt-[max(0.875rem,env(safe-area-inset-top))] pr-14 sm:px-6 sm:py-4 sm:pr-14">
          <DialogTitle className="font-fraunces text-lg sm:text-xl text-ink">
            Nettoyer les doublons du carnet
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            Comparez les plats proches détectés dans vos idées et choisissez
            ceux à fusionner ou à conserver séparément.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
          {!currentPair ? (
            <div className="flex flex-col items-center gap-3 rounded-2xl border border-primary/25 bg-primary/5 px-4 py-8 text-center">
              <div className="flex size-11 items-center justify-center rounded-full bg-primary/15 text-primary">
                <CheckCircle2 className="size-6" />
              </div>
              <p className="font-fraunces text-base font-semibold text-ink">
                Aucun doublon détecté dans votre carnet d&apos;idées.
              </p>
              <p className="max-w-sm text-xs text-muted-foreground">
                Votre catalogue est propre et prêt à être posé sur vos prochains
                plannings.
              </p>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-ink">
                  {pairs.length} doublon{pairs.length > 1 ? "s" : ""} probable
                  {pairs.length > 1 ? "s" : ""} restant
                  {pairs.length > 1 ? "s" : ""}
                </span>
              </div>

              <div className="flex items-start gap-2 rounded-xl border border-line bg-bg px-3 py-2 text-xs text-muted-foreground">
                <Info className="mt-0.5 size-3.5 shrink-0 text-primary" />
                <span>
                  En cas de fusion, tous les créneaux de planning utilisant le
                  plat supprimé sont automatiquement réaffectés au plat conservé.
                </span>
              </div>

              <DuplicateConflictCard
                contextLabel="Doublon détecté"
                leftLabel="Plat 1"
                leftTitle={currentPair.first.name}
                leftIngredients={currentPair.first.ingredients}
                rightLabel="Plat 2"
                rightTitle={currentPair.second.name}
                rightIngredients={currentPair.second.ingredients}
                options={options}
                onSelect={handleChoice}
                disabled={busyOption !== null}
                busyOption={busyOption}
              />
            </div>
          )}
        </div>

        <div className="shrink-0 flex justify-end border-t border-line bg-surface px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
          <Button
            type="button"
            variant="outline"
            className="min-h-11 w-full rounded-xl sm:w-auto"
            onClick={() => handleOpenChange(false)}
            disabled={busyOption !== null}
          >
            Fermer
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
