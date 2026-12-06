"use client"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { AlertCircle, ArrowRight, Copy, RefreshCw, X } from "lucide-react"
import type { MealWithIngredients } from "@/lib/domain/meals"

export type MealMergeOption = "update_existing" | "keep_both" | "keep_existing"

export type MealMergeCandidate = {
  name: string
  ingredientNames: { name: string; quantity?: string | null }[]
}

export function MealMergeDialog({
  open,
  onOpenChange,
  existingMeal,
  incomingMeal,
  onResolve,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  existingMeal: MealWithIngredients | null
  incomingMeal: MealMergeCandidate | null
  onResolve: (action: MealMergeOption) => void
}) {
  if (!existingMeal || !incomingMeal) return null

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent mobileLayout="fullscreen" className="sm:max-w-lg">
        <DialogHeader className="shrink-0 border-b border-line bg-surface px-4 pb-3 pt-[max(0.875rem,env(safe-area-inset-top))] pr-14 sm:px-6 sm:py-4 sm:pr-14">
          <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
            <AlertCircle className="size-5 shrink-0" />
            <DialogTitle className="font-fraunces text-lg sm:text-xl text-ink">
              Plat similaire déjà présent
            </DialogTitle>
          </div>
          <DialogDescription className="text-xs text-muted-foreground pt-1">
            Un plat avec un titre proche existe déjà dans vos idées. Choisissez comment vous souhaitez gérer cette recette.
          </DialogDescription>
        </DialogHeader>

        {/* Comparatif côte à côte / empilé */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {/* Version actuelle */}
            <div className="flex min-w-0 flex-col gap-2 rounded-xl border border-line bg-muted/30 p-3">
              <span className="min-w-0 break-words text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
                Version actuelle (dans vos idées)
              </span>
              <p className="font-fraunces min-w-0 break-words text-base font-bold text-ink">
                {existingMeal.name}
              </p>
              <div className="mt-1 flex min-w-0 flex-col gap-1">
                <span className="min-w-0 break-words text-[11px] font-semibold text-muted-foreground">
                  Ingrédients ({existingMeal.ingredients.length}) :
                </span>
                {existingMeal.ingredients.length === 0 ? (
                  <p className="text-xs italic text-muted-foreground">
                    Aucun ingrédient renseigné
                  </p>
                ) : (
                  <ul className="flex flex-wrap gap-1">
                    {existingMeal.ingredients.map((ing) => (
                      <li
                        key={ing.id}
                        className="max-w-full min-w-0 break-words rounded-md border border-line/60 bg-surface px-1.5 py-0.5 text-[11px] font-medium text-ink"
                      >
                        {ing.quantity ? `${ing.quantity} ` : ""}
                        {ing.name}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {/* Nouvelle version */}
            <div className="flex min-w-0 flex-col gap-2 rounded-xl border border-primary/30 bg-primary/5 p-3">
              <span className="min-w-0 break-words text-[10px] font-bold uppercase tracking-wider text-primary">
                Nouvelle version
              </span>
              <p className="font-fraunces min-w-0 break-words text-base font-bold text-ink">
                {incomingMeal.name}
              </p>
              <div className="mt-1 flex min-w-0 flex-col gap-1">
                <span className="min-w-0 break-words text-[11px] font-semibold text-muted-foreground">
                  Ingrédients ({incomingMeal.ingredientNames.length}) :
                </span>
                {incomingMeal.ingredientNames.length === 0 ? (
                  <p className="text-xs italic text-muted-foreground">
                    Aucun ingrédient renseigné
                  </p>
                ) : (
                  <ul className="flex flex-wrap gap-1">
                    {incomingMeal.ingredientNames.map((ing, idx) => (
                      <li
                        key={idx}
                        className="max-w-full min-w-0 break-words rounded-md border border-primary/20 bg-surface px-1.5 py-0.5 text-[11px] font-medium text-ink"
                      >
                        {ing.quantity ? `${ing.quantity} ` : ""}
                        {ing.name}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Actions de résolution */}
        <div className="shrink-0 flex flex-col gap-2 border-t border-line bg-surface px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
          <Button
            type="button"
            variant="default"
            size="sm"
            className="tap-press min-h-11 justify-between rounded-xl font-semibold text-xs"
            onClick={() => onResolve("update_existing")}
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <RefreshCw className="size-3.5 shrink-0" />
              <span className="truncate">Même plat, remplacer la recette</span>
            </span>
            <ArrowRight className="size-3.5 shrink-0" />
          </Button>

          <Button
            type="button"
            variant="outline"
            size="sm"
            className="tap-press min-h-11 justify-between rounded-xl border-line bg-surface text-xs font-semibold hover:bg-muted"
            onClick={() => onResolve("keep_both")}
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <Copy className="size-3.5 shrink-0" />
              <span className="truncate">Plats différents, garder les deux</span>
            </span>
            <ArrowRight className="size-3.5 shrink-0" />
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="tap-press min-h-11 justify-center rounded-xl text-xs text-muted-foreground hover:text-ink"
            onClick={() => onResolve("keep_existing")}
          >
            <X className="size-3.5 shrink-0 mr-1" />
            <span>Même plat, garder l&apos;existant</span>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
