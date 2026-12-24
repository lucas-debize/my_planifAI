"use client"

import { useState, useTransition } from "react"
import {
  Loader2,
  RefreshCw,
  Sparkles,
  Utensils,
} from "lucide-react"
import { toast } from "sonner"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Label } from "@/components/ui/label"
import { parseISODate, slotTitleDate } from "@/lib/dates"
import { SLOT_LABEL, type SlotKind } from "@/lib/week"
import {
  applyRerollToProposals,
  generateWeekPlanProposal,
  type AutoPlanOptions,
  type PlanProposal,
} from "@/lib/ai/auto-planner"
import { applyAutoPlanAction } from "@/lib/actions/auto-plan"
import { actionErrorMessage } from "@/lib/errors"
import type { MealWithIngredients } from "@/lib/domain/meals"
import type { WeekSlot } from "@/lib/domain/slots"
import { cn } from "@/lib/utils"

export function MagicPlanDialog(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  slots: WeekSlot[]
  meals: MealWithIngredients[]
  onApplied: (
    appliedSlots: {
      date: string
      kind: SlotKind
      meal: { id: string; name: string }
    }[]
  ) => void
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open ? <MagicPlanModalContent {...props} /> : null}
    </Dialog>
  )
}

function MagicPlanModalContent({
  onOpenChange,
  slots,
  meals,
  onApplied,
}: {
  onOpenChange: (open: boolean) => void
  slots: WeekSlot[]
  meals: MealWithIngredients[]
  onApplied: (
    appliedSlots: {
      date: string
      kind: SlotKind
      meal: { id: string; name: string }
    }[]
  ) => void
}) {
  const [onlyCatalog, setOnlyCatalog] = useState(true)
  const [stockOrCravings, setStockOrCravings] = useState("")
  const [proposals, setProposals] = useState<PlanProposal[]>(() =>
    generateWeekPlanProposal({
      slots,
      catalogMeals: meals,
      options: { mode: "balanced", onlyCatalog: true },
    })
  )
  const [isApplying, startApplyTransition] = useTransition()

  const emptySlotsCount = slots.filter((s) => s.meal === null).length

  function generate(catalog = onlyCatalog, text = stockOrCravings) {
    const opts: AutoPlanOptions = {
      mode: "balanced",
      onlyCatalog: catalog,
      stockOrCravings: text,
    }
    const generated = generateWeekPlanProposal({
      slots,
      catalogMeals: meals,
      options: opts,
    })
    setProposals(generated)
  }

  function handleRerollSlot(index: number) {
    const result = applyRerollToProposals({
      index,
      proposals,
      catalogMeals: meals,
      existingSlots: slots,
      options: {
        mode: "balanced",
        onlyCatalog,
        stockOrCravings,
      },
    })

    if (!result) {
      toast.info(
        onlyCatalog
          ? "Aucun autre plat disponible dans votre carnet pour ce créneau."
          : "Aucune autre alternative disponible pour ce créneau."
      )
      return
    }

    setProposals(result.proposals)
    toast.success(`Créneau remplacé : « ${result.replacement.name} »`)
  }

  function handleApplyGenerator() {
    if (proposals.length === 0) return

    startApplyTransition(async () => {
      try {
        const result = await applyAutoPlanAction(
          proposals.map((p) => ({
            date: p.date,
            kind: p.kind,
            meal: {
              id: p.meal.id,
              name: p.meal.name,
              ingredients: p.meal.ingredients,
              origin: p.meal.origin,
              isBigMeal: p.meal.isBigMeal,
              isLeftover: p.meal.isLeftover,
              leftoverOf: p.meal.leftoverOf,
            },
          }))
        )
        onApplied(result.slots)
        toast.success(
          `${result.count} repas planifié${result.count > 1 ? "s" : ""} ! Les ingrédients sont ajoutés aux courses.`
        )
        onOpenChange(false)
      } catch (err) {
        toast.error(actionErrorMessage(err))
      }
    })
  }

  const categoryEmoji: Record<string, string> = {
    poisson: "🐟 Poisson",
    viande: "🥩 Viande",
    vege: "🥬 Végé",
    feculent: "🍝 Féculent",
  }

  return (
    <DialogContent mobileLayout="fullscreen" className="sm:max-w-xl">
      <DialogHeader className="shrink-0 border-b border-line bg-surface px-4 pb-3 pt-[max(0.875rem,env(safe-area-inset-top))] pr-14 sm:px-6 sm:py-4 sm:pr-14">
        <div className="flex items-center gap-2.5">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Sparkles className="size-5" />
          </div>
          <div className="min-w-0">
            <DialogTitle className="font-fraunces text-lg sm:text-xl text-ink">
              Générer la semaine avec l&apos;IA
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Complète les créneaux vides automatiquement.
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>

      {emptySlotsCount === 0 ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-8 sm:px-6 flex flex-col items-center justify-center gap-2 text-center">
          <Utensils className="size-8 text-muted-foreground/60" />
          <p className="font-fraunces text-base text-ink">
            Tous les créneaux de cette semaine sont déjà remplis !
          </p>
          <p className="max-w-xs text-xs text-muted-foreground">
            Videz quelques créneaux pour laisser l&apos;IA vous faire des propositions équilibrées.
          </p>
        </div>
      ) : (
        <>
          <div
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6 flex flex-col gap-3 touch-pan-y"
            style={{ WebkitOverflowScrolling: "touch" }}
          >
            {/* Options et personnalisation */}
            <div className="flex flex-col gap-2 rounded-xl border border-line bg-muted/30 p-2.5 text-xs">
              <div className="flex flex-col gap-1.5 w-full">
                <div className="flex items-center justify-between text-[11px] font-semibold text-muted-foreground">
                  <span>En stock ou envie</span>
                  {stockOrCravings.trim() ? (
                    <button
                      type="button"
                      className="text-[10px] text-primary hover:underline font-normal"
                      onClick={() => setStockOrCravings("")}
                    >
                      Effacer
                    </button>
                  ) : null}
                </div>
                <Input
                  value={stockOrCravings}
                  onChange={(e) => setStockOrCravings(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault()
                      generate(onlyCatalog, stockOrCravings)
                    }
                  }}
                  placeholder="ex: courgettes, pâtes, poulet..."
                  className="h-8.5 rounded-lg text-xs bg-surface border-line"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div className="flex items-center gap-2">
                  <Switch
                    id="catalog-only"
                    checked={onlyCatalog}
                    onCheckedChange={(checked) => setOnlyCatalog(checked)}
                  />
                  <Label htmlFor="catalog-only" className="cursor-pointer font-medium text-xs">
                    Mon carnet uniquement
                  </Label>
                </div>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="tap-press h-8 gap-1.5 px-3 text-xs font-semibold text-primary border-primary/30 bg-primary/5 hover:bg-primary/15 shadow-2xs"
                  onClick={() => generate(onlyCatalog, stockOrCravings)}
                  disabled={isApplying}
                >
                  <RefreshCw className="size-3.5" />
                  <span>Tout régénérer</span>
                </Button>
              </div>
            </div>

            {/* Liste des propositions créneau par créneau */}
            <div className="flex flex-col gap-2">
              {proposals.map((proposal, index) => {
                const parsed = parseISODate(proposal.date)
                const dateLabel = parsed ? slotTitleDate(parsed) : proposal.date

                return (
                  <div
                    key={`${proposal.date}:${proposal.kind}`}
                    className="flex items-center justify-between gap-2.5 sm:gap-3 rounded-xl border border-line bg-surface/80 p-2.5 transition-colors hover:bg-muted/40"
                  >
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">
                        {dateLabel} · {SLOT_LABEL[proposal.kind]}
                      </span>
                      <span className="line-clamp-2 break-words font-fraunces text-sm font-semibold leading-snug text-ink">
                        {proposal.meal.name}
                      </span>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                        <span className="rounded-md bg-muted px-1.5 py-0.5 font-medium text-muted-foreground">
                          {categoryEmoji[proposal.meal.category] ?? "Équilibré"}
                        </span>
                        {proposal.meal.isLeftover ? (
                          <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 font-medium text-amber-800 dark:text-amber-300">
                            🍲 Reste auto
                          </span>
                        ) : (
                          <span
                            className={cn(
                              "rounded-md px-1.5 py-0.5 font-medium",
                              proposal.meal.origin === "catalog"
                                ? "bg-primary/10 text-primary"
                                : "bg-accent/15 text-accent-fg"
                            )}
                          >
                            {proposal.meal.origin === "catalog" ? "📖 Mon carnet" : "✨ Idée IA"}
                          </span>
                        )}
                        {proposal.meal.isBigMeal ? (
                          <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 font-medium text-amber-800 dark:text-amber-300">
                            🍲 Gros repas
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="tap-press h-8 gap-1.5 shrink-0 px-2.5 text-xs border-line text-muted-foreground hover:text-ink hover:border-line-active"
                      title="Régénérer ce créneau"
                      onClick={() => handleRerollSlot(index)}
                      disabled={isApplying}
                    >
                      <RefreshCw className="size-3 text-primary" />
                      <span className="hidden sm:inline">Changer</span>
                    </Button>
                  </div>
                )
              })}
            </div>
          </div>

          <div className="shrink-0 flex flex-col gap-2 border-t border-line bg-surface px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-row sm:items-center sm:justify-between sm:px-6">
            <span className="text-center text-xs text-muted-foreground sm:text-left">
              {proposals.length} créneau{proposals.length > 1 ? "x" : ""} à compléter
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-11 shrink-0 rounded-xl"
                onClick={() => onOpenChange(false)}
                disabled={isApplying}
              >
                Annuler
              </Button>
              <Button
                type="button"
                onClick={handleApplyGenerator}
                disabled={proposals.length === 0 || isApplying}
                className="min-h-11 flex-1 gap-2 rounded-xl sm:flex-initial"
              >
                {isApplying ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    <span>Application...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="size-4" />
                    <span>Appliquer au planning</span>
                  </>
                )}
              </Button>
            </div>
          </div>
        </>
      )}
    </DialogContent>
  )
}
