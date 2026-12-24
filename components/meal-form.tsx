"use client"

import { useMemo, useState } from "react"
import { toast } from "sonner"
import { AlertTriangle, Check, Loader2, Pencil, Sparkles, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { ingredientCountLabel } from "@/components/meal-picker"
import { generateBasicRecipesAction } from "@/lib/actions/ai"
import { upsertMeal } from "@/lib/actions/meals"
import { actionErrorMessage } from "@/lib/errors"
import { displayName, normalizeName } from "@/lib/ingredients"
import { cleanIngredientName, extractIngredientQuantity } from "@/lib/ai/recipe-extractor"
import type { MealWithIngredients } from "@/lib/domain/meals"
import { findSimilarMeal } from "@/lib/domain/meal-similarity"
import { MealMergeDialog, type MealMergeOption } from "@/components/meal-merge-dialog"

export type FormIngredientItem = {
  name: string
  quantity?: string | null
}

export function MealForm({
  meal,
  initialName,
  knownIngredients,
  submitLabel = "Enregistrer",
  existingMeals,
  onSaved,
  onCancel,
}: {
  meal?: MealWithIngredients
  initialName?: string
  knownIngredients: { id: string; name: string }[]
  submitLabel?: string
  existingMeals?: MealWithIngredients[]
  onSaved: (saved: MealWithIngredients) => void
  onCancel?: () => void
}) {
  const [name, setName] = useState(meal?.name ?? initialName ?? "")
  const [isBigMeal, setIsBigMeal] = useState(Boolean(meal?.isBigMeal))
  const [ingredients, setIngredients] = useState<FormIngredientItem[]>(() =>
    meal?.ingredients.map((item) => ({
      name: item.name,
      quantity: item.quantity ?? null,
    })) ?? []
  )
  const [draft, setDraft] = useState("")
  const [pending, setPending] = useState(false)
  const [isSuggesting, setIsSuggesting] = useState(false)
  const [open, setOpen] = useState(false)

  // Édition d'un ingrédient spécifique
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [editName, setEditName] = useState("")
  const [editQty, setEditQty] = useState("")

  const [mergeDialogOpen, setMergeDialogOpen] = useState(false)
  const [pendingSimilarMeal, setPendingSimilarMeal] = useState<MealWithIngredients | null>(null)

  const duplicateMeal = useMemo(() => {
    if (!name.trim() || !existingMeals) return null
    return findSimilarMeal(name, existingMeals, meal?.id)
  }, [meal?.id, name, existingMeals])
  const selectedNorms = useMemo(
    () => new Set(ingredients.map((i) => normalizeName(i.name))),
    [ingredients]
  )

  const suggestions = useMemo(() => {
    const query = normalizeName(draft)
    if (!query) return []
    return knownIngredients.filter((item) => {
      const norm = normalizeName(item.name)
      return norm.startsWith(query) && !selectedNorms.has(norm)
    })
  }, [draft, knownIngredients, selectedNorms])

  function parseInputToIngredient(part: string): FormIngredientItem | null {
    const trimmed = part.trim()
    if (!trimmed) return null
    const cleaned = cleanIngredientName(trimmed)
    const name = displayName(cleaned || trimmed)
    if (!name) return null
    const quantity = extractIngredientQuantity(trimmed) ?? null
    return { name, quantity }
  }

  function addIngredient(value: string) {
    const parts = value
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
    if (parts.length === 0) return

    setIngredients((current) => {
      const next = [...current]
      const seen = new Set(current.map((i) => normalizeName(i.name)))
      for (const part of parts) {
        const item = parseInputToIngredient(part)
        if (!item) continue
        const norm = normalizeName(item.name)
        if (!norm || seen.has(norm)) continue
        seen.add(norm)
        next.push(item)
      }
      return next
    })
    setDraft("")
    setOpen(false)
  }

  function startEditing(index: number) {
    const target = ingredients[index]
    if (!target) return
    setEditingIndex(index)
    setEditName(target.name)
    setEditQty(target.quantity ?? "")
  }

  function saveEditing() {
    if (editingIndex === null) return
    const target = ingredients[editingIndex]
    if (!target) {
      setEditingIndex(null)
      return
    }

    const nextName = displayName(editName)
    if (!nextName) {
      // Si le nom est vidé, on supprime l'ingrédient
      setIngredients((current) => current.filter((_, idx) => idx !== editingIndex))
      setEditingIndex(null)
      return
    }

    const nextNorm = normalizeName(nextName)
    const nextQty = editQty.trim() || null

    setIngredients((current) => {
      const taken = current.some(
        (item, idx) => idx !== editingIndex && normalizeName(item.name) === nextNorm
      )
      if (taken) {
        toast.error("Cet ingrédient est déjà présent dans la liste.")
        return current
      }
      return current.map((item, idx) =>
        idx === editingIndex ? { name: nextName, quantity: nextQty } : item
      )
    })
    setEditingIndex(null)
  }

  function onDraftKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault()
      addIngredient(draft)
    }
  }

  function prepareIngredients(): FormIngredientItem[] {
    const list = [...ingredients]
    if (editingIndex !== null && list[editingIndex]) {
      const nextName = displayName(editName)
      if (nextName) {
        list[editingIndex] = {
          name: nextName,
          quantity: editQty.trim() || null,
        }
      }
    }
    if (draft.trim()) {
      const parts = draft
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean)
      const seen = new Set(list.map((i) => normalizeName(i.name)))
      for (const part of parts) {
        const item = parseInputToIngredient(part)
        if (!item) continue
        const norm = normalizeName(item.name)
        if (!norm || seen.has(norm)) continue
        seen.add(norm)
        list.push(item)
      }
    }
    return list
  }

  async function executeSave(targetMealId?: string) {
    if (!name.trim()) {
      toast.error("Donne un nom au plat.")
      return
    }

    const submitIngredients = prepareIngredients()
    setIngredients(submitIngredients)
    setDraft("")
    setOpen(false)
    setEditingIndex(null)

    setPending(true)
    try {
      const saved = await upsertMeal({
        id: targetMealId ?? meal?.id,
        name: name.trim(),
        ingredientNames: submitIngredients,
        isBigMeal,
      })
      toast.success(
        targetMealId ? "Ancien plat écrasé et mis à jour" : "Plat enregistré"
      )
      onSaved(saved)
    } catch (error) {
      toast.error(actionErrorMessage(error))
    } finally {
      setPending(false)
    }
  }

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault()
    if (!name.trim()) {
      toast.error("Donne un nom au plat.")
      return
    }

    if (!meal && existingMeals) {
      const similar = findSimilarMeal(name, existingMeals)
      if (similar) {
        setPendingSimilarMeal(similar)
        setMergeDialogOpen(true)
        return
      }
    }

    await executeSave()
  }

  async function handleSuggestBasicRecipe() {
    const dishName = name.trim()
    if (dishName.length < 2 || isSuggesting || pending) return

    setIsSuggesting(true)
    try {
      const res = await generateBasicRecipesAction([dishName])
      const dishNorm = normalizeName(dishName)
      const recipe =
        res.recipes[dishName] ??
        Object.entries(res.recipes).find(
          ([key]) => normalizeName(key) === dishNorm
        )?.[1]

      if (!recipe || recipe.ingredients.length === 0) {
        toast.info(
          "Aucune recette basique trouvée pour ce plat. Ajoutez vos ingrédients manuellement."
        )
        return
      }

      const existingNorms = new Set(
        ingredients.map((item) => normalizeName(item.name))
      )
      const toAdd: FormIngredientItem[] = []
      for (const ing of recipe.ingredients) {
        const cleanedName = displayName(ing.name)
        const norm = normalizeName(cleanedName)
        if (!norm || existingNorms.has(norm)) continue
        existingNorms.add(norm)
        toAdd.push({
          name: cleanedName,
          quantity: ing.quantity?.trim() || null,
        })
      }

      if (toAdd.length === 0) {
        toast.info(
          "Tous les ingrédients de la recette basique sont déjà dans la liste."
        )
        return
      }

      setIngredients((current) => {
        const seen = new Set(current.map((item) => normalizeName(item.name)))
        const next = [...current]
        for (const item of toAdd) {
          const norm = normalizeName(item.name)
          if (!norm || seen.has(norm)) continue
          seen.add(norm)
          next.push(item)
        }
        return next
      })

      const plural = toAdd.length > 1
      const sourceLabel =
        recipe.recipeSource === "ai"
          ? `suggéré${plural ? "s" : ""} par l'IA`
          : `suggéré${plural ? "s" : ""} depuis le répertoire local`
      toast.success(
        `${toAdd.length} ingrédient${plural ? "s" : ""} ${sourceLabel} (modifiable${plural ? "s" : ""} librement).`
      )
    } catch (error) {
      toast.error(actionErrorMessage(error))
    } finally {
      setIsSuggesting(false)
    }
  }

  function handleResolveMerge(action: MealMergeOption) {
    if (!pendingSimilarMeal) return
    setMergeDialogOpen(false)

    if (action === "update_existing") {
      executeSave(pendingSimilarMeal.id)
    } else if (action === "keep_both") {
      executeSave()
    } else {
      toast.info("Le nouveau plat n'a pas été ajouté.")
      onCancel?.()
    }
  }

  return (
    <>
      <form className="flex flex-col gap-5" onSubmit={onSubmit}>
      <div className="flex flex-col gap-2">
        <Label htmlFor="meal-name">Nom du plat</Label>
        <Input
          id="meal-name"
          value={name}
          maxLength={80}
          required
          placeholder="ex: Poulet basquaise, Salade niçoise..."
          className="min-h-11 rounded-xl border-line/80 bg-surface shadow-2xs text-base font-semibold focus-visible:ring-primary/30"
          onChange={(event) => setName(event.target.value)}
        />
      </div>

      <div className="flex items-center justify-between gap-3 rounded-xl border border-line/80 bg-surface px-3.5 py-2.5 shadow-2xs">
        <div className="min-w-0">
          <Label
            htmlFor="meal-big-meal"
            className="cursor-pointer text-sm font-semibold text-ink"
          >
            🍲 Gros repas
          </Label>
          <p className="text-xs text-muted-foreground">
            Met un reste au repas suivant
          </p>
        </div>
        <Switch
          id="meal-big-meal"
          checked={isBigMeal}
          onCheckedChange={setIsBigMeal}
        />
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label htmlFor="ingredient-draft">Ingrédients &amp; Quantités</Label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="tap-press h-8 gap-1.5 rounded-lg border-primary/30 bg-primary/5 px-2.5 text-xs font-semibold text-primary hover:bg-primary/10 hover:text-primary"
            disabled={name.trim().length < 2 || isSuggesting || pending}
            onClick={handleSuggestBasicRecipe}
          >
            {isSuggesting ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <Sparkles className="size-3.5" />
            )}
            <span className="sm:hidden">Recette IA</span>
            <span className="hidden sm:inline">Recette basique IA</span>
          </Button>
        </div>
        <span className="hidden text-[11px] text-muted-foreground sm:block">
          Cliquez sur un ingrédient pour modifier sa quantité
        </span>

        <div className="flex flex-wrap gap-2">
          {ingredients.map((item, index) =>
            editingIndex === index ? (
              <div
                key={index}
                className="flex min-h-12 w-full items-center gap-1.5 rounded-xl border border-primary bg-surface p-1 shadow-xs sm:inline-flex sm:w-auto"
              >
                <Input
                  value={editQty}
                  placeholder="Qté"
                  autoFocus
                  maxLength={40}
                  className="h-9 w-16 shrink-0 px-2 font-mono text-xs sm:w-20"
                  onChange={(e) => setEditQty(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault()
                      saveEditing()
                    }
                    if (e.key === "Escape") setEditingIndex(null)
                  }}
                />
                <Input
                  value={editName}
                  maxLength={80}
                  className="h-9 min-w-0 flex-1 px-2 text-xs"
                  onChange={(e) => setEditName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault()
                      saveEditing()
                    }
                    if (e.key === "Escape") setEditingIndex(null)
                  }}
                />
                <button
                  type="button"
                  onClick={saveEditing}
                  aria-label="Valider la modification"
                  className="tap-press inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground hover:bg-primary/90"
                >
                  <Check className="size-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setEditingIndex(null)}
                  aria-label="Annuler la modification"
                  className="tap-press inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted"
                >
                  <X className="size-4" />
                </button>
              </div>
            ) : (
              <span
                key={index}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-line bg-muted/60 pl-2.5 pr-1.5 py-1 text-sm text-ink transition-colors hover:border-line-active"
              >
                {item.quantity ? (
                  <span className="rounded bg-primary/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-primary">
                    {item.quantity}
                  </span>
                ) : null}
                <button
                  type="button"
                  className="tap-press max-w-[14rem] truncate text-xs font-medium hover:underline"
                  onClick={() => startEditing(index)}
                  title="Modifier le nom ou la quantité"
                >
                  {item.name}
                </button>
                <button
                  type="button"
                  className="tap-press inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-background hover:text-ink"
                  onClick={() => startEditing(index)}
                  aria-label={`Modifier ${item.name}`}
                  title="Modifier"
                >
                  <Pencil className="size-3" />
                </button>
                <button
                  type="button"
                  className="tap-press inline-flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  aria-label={`Supprimer ${item.name}`}
                  onClick={() =>
                    setIngredients((current) =>
                      current.filter((_, idx) => idx !== index)
                    )
                  }
                >
                  <X className="size-3.5" />
                </button>
              </span>
            )
          )}
        </div>

        <Input
          id="ingredient-draft"
          value={draft}
          placeholder="ex: 200g farine, 3 oeufs..."
          className="min-h-11 rounded-xl border-line/80 bg-surface shadow-2xs text-sm focus-visible:ring-primary/30"
          onChange={(event) => {
            setDraft(event.target.value)
            setOpen(true)
          }}
          onKeyDown={onDraftKeyDown}
        />
        {open && suggestions.length > 0 ? (
          <ul
            className="flex max-h-40 flex-col gap-1 overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-sm"
            aria-label="Suggestions d'ingrédients"
          >
            {suggestions.slice(0, 5).map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="tap-press flex min-h-10 w-full items-center rounded-md px-3 text-left text-sm hover:bg-muted"
                  onClick={() => addIngredient(item.name)}
                >
                  {item.name}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {duplicateMeal ? (
        <div className="flex flex-col gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="flex-1">
              <p className="font-semibold">Plat similaire déjà présent</p>
              <p className="mt-0.5 text-amber-800/90 dark:text-amber-300/90">
                Un plat nommé « {duplicateMeal.name} » existe déjà dans vos idées ({ingredientCountLabel(duplicateMeal.ingredients.length)}).
              </p>
            </div>
          </div>
          {!meal ? (
            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 text-xs font-semibold bg-surface border-line"
                onClick={() => {
                  setPendingSimilarMeal(duplicateMeal)
                  setMergeDialogOpen(true)
                }}
              >
                Comparer &amp; Fusionner
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-2.5 sm:flex-row sm:justify-end pt-2">
        {onCancel ? (
          <Button
            type="button"
            variant="outline"
            className="tap-press min-h-11 sm:min-h-12 rounded-xl font-medium"
            onClick={onCancel}
          >
            Annuler
          </Button>
        ) : null}
        <Button type="submit" className="tap-press min-h-11 sm:min-h-12 rounded-xl font-semibold shadow-xs px-6" disabled={pending}>
          {pending ? (
            <>
              <Loader2 className="mr-2 size-4 animate-spin" />
              Enregistrement…
            </>
          ) : (
            submitLabel
          )}
        </Button>
      </div>
    </form>
      <MealMergeDialog
        open={mergeDialogOpen}
        onOpenChange={setMergeDialogOpen}
        existingMeal={pendingSimilarMeal}
        incomingMeal={pendingSimilarMeal ? { name: name.trim(), ingredientNames: prepareIngredients() } : null}
        onResolve={handleResolveMerge}
      />
    </>
  )
}
