"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { CalendarDays, Sparkles } from "lucide-react"
import { toast } from "sonner"
import { PageHeader } from "@/components/page-header"
import { MealForm } from "@/components/meal-form"
import { MagicRecipeDialog } from "@/components/magic-recipe-dialog"
import { Button } from "@/components/ui/button"
import { setSlot } from "@/lib/actions/slots"
import { parseISODate, slotTitleDate } from "@/lib/dates"
import { SLOT_LABEL, type SlotKind } from "@/lib/week"
import type { MealWithIngredients } from "@/lib/domain/meals"

export function NewMealPage({
  initialName,
  date,
  kind,
  knownIngredients,
  existingMeals,
}: {
  initialName?: string
  date?: string
  kind?: string
  knownIngredients: { id: string; name: string }[]
  existingMeals?: MealWithIngredients[]
}) {
  const router = useRouter()
  const [magicOpen, setMagicOpen] = useState(false)

  const slotKind: SlotKind | null =
    kind === "dejeuner" || kind === "diner" ? kind : null
  const isSlot = Boolean(date && slotKind)
  const parsedDate = date ? parseISODate(date) : null
  const dateLabel = parsedDate ? slotTitleDate(parsedDate) : date

  async function assignToSlotOrNavigate(saved: MealWithIngredients) {
    if (isSlot && date && slotKind) {
      try {
        await setSlot({
          date,
          kind: slotKind,
          mealId: saved.id,
        })
        const kindLabel = SLOT_LABEL[slotKind].toLowerCase()
        toast.success(`${saved.name} posé au ${kindLabel}`)
        router.push("/semaine")
        return
      } catch {
        // continue to navigation fallback
      }
    }
    router.push("/idees")
  }

  async function onSaved(saved: MealWithIngredients) {
    router.refresh()
    await assignToSlotOrNavigate(saved)
  }

  async function handleBatchImported(importedMeals: MealWithIngredients[]) {
    router.refresh()
    if (isSlot && date && slotKind && importedMeals.length === 1) {
      await assignToSlotOrNavigate(importedMeals[0])
      return
    }
    router.push("/idees")
  }

  return (
    <>
      <PageHeader
        title="Nouvelle idée"
        backHref={isSlot ? "/semaine" : "/idees"}
        backLabel={isSlot ? "Retour au planning" : "Retour aux idées"}
        actions={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setMagicOpen(true)}
            className="tap-press min-h-10 gap-1.5 rounded-xl border-primary/30 bg-primary/10 px-2.5 text-xs font-semibold text-primary shadow-2xs hover:bg-primary/20 sm:px-3"
          >
            <Sparkles className="size-4 shrink-0 text-primary" />
            <span className="hidden sm:inline">Analyser une recette</span>
            <span className="sm:hidden">Analyser</span>
          </Button>
        }
      />
      <div className="px-4 pt-4 pb-8 md:max-w-lg md:px-8">
        {isSlot && slotKind && dateLabel ? (
          <div className="mb-4 inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-primary/8 px-3 py-1 text-xs font-semibold text-primary">
            <CalendarDays className="size-3.5 shrink-0" />
            <span>
              {SLOT_LABEL[slotKind]} · {dateLabel}
            </span>
          </div>
        ) : null}
        <MealForm
          initialName={initialName}
          knownIngredients={knownIngredients}
          existingMeals={existingMeals}
          submitLabel={isSlot ? "Ajouter au créneau" : "Enregistrer"}
          onCancel={() => router.push(isSlot ? "/semaine" : "/idees")}
          onSaved={onSaved}
        />
      </div>

      <MagicRecipeDialog
        open={magicOpen}
        onOpenChange={setMagicOpen}
        defaultImportMode="recipe"
        existingMeals={existingMeals}
        onBatchImported={handleBatchImported}
      />
    </>
  )
}
