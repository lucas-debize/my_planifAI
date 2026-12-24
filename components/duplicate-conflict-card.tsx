"use client"

import type { ReactNode } from "react"
import { Check, Loader2 } from "lucide-react"
import { cn } from "@/lib/utils"

export type DuplicateConflictIngredient = {
  name: string
  quantity?: string | null
}

export type DuplicateConflictOption<T extends string> = {
  value: T
  label: string
  description?: string
  icon?: ReactNode
}

export type DuplicateConflictCardProps<T extends string> = {
  contextLabel: string
  leftLabel: string
  leftTitle: string
  leftIngredients: readonly DuplicateConflictIngredient[]
  rightLabel: string
  rightTitle: string
  rightIngredients: readonly DuplicateConflictIngredient[]
  options: readonly DuplicateConflictOption<T>[]
  selected?: T
  onSelect: (value: T) => void
  disabled?: boolean
  busyOption?: T | null
  className?: string
}

export function DuplicateConflictCard<T extends string>({
  contextLabel,
  leftLabel,
  leftTitle,
  leftIngredients,
  rightLabel,
  rightTitle,
  rightIngredients,
  options,
  selected,
  onSelect,
  disabled = false,
  busyOption = null,
  className,
}: DuplicateConflictCardProps<T>) {
  const isResolved = selected !== undefined

  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-2.5 rounded-2xl border bg-surface p-3 shadow-2xs transition-colors sm:gap-3 sm:p-4",
        isResolved ? "border-primary/35" : "border-amber-500/40",
        className
      )}
    >
      {/* En-tête : contexte + statut */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex max-w-full min-w-0 break-words items-center rounded-full border border-line bg-bg px-2.5 py-0.5 text-[11px] font-semibold text-ink">
          {contextLabel}
        </span>
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold",
            isResolved
              ? "border-primary/25 bg-primary/10 text-primary"
              : "border-amber-500/35 bg-amber-500/15 text-amber-800 dark:text-amber-300"
          )}
        >
          {isResolved ? (
            <>
              <Check className="size-3" />
              <span>Tranché</span>
            </>
          ) : (
            <span>À trancher</span>
          )}
        </span>
      </div>

      {/* Comparatif côte à côte (empilé sur mobile) */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <ComparisonColumn
          label={leftLabel}
          title={leftTitle}
          ingredients={leftIngredients}
          variant="neutral"
        />
        <ComparisonColumn
          label={rightLabel}
          title={rightTitle}
          ingredients={rightIngredients}
          variant="primary"
        />
      </div>

      {/* 3 choix explicites sans présélection */}
      <div className="flex flex-col gap-2 pt-0.5">
        {options.map((option) => {
          const isSelected = selected === option.value
          const isBusy = busyOption === option.value
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={isSelected}
              disabled={disabled || busyOption !== null}
              onClick={() => onSelect(option.value)}
              className={cn(
                "tap-press flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-all disabled:cursor-not-allowed disabled:opacity-60",
                isSelected
                  ? "border-primary bg-primary/10 font-semibold text-primary shadow-2xs"
                  : "border-line bg-surface font-medium text-ink hover:border-line-hover hover:bg-bg/80"
              )}
            >
              <span className="flex min-w-0 flex-1 items-center gap-2">
                {option.icon ? (
                  <span className="shrink-0">{option.icon}</span>
                ) : null}
                <span className="min-w-0 flex-1">
                  <span className="block min-w-0 break-words">{option.label}</span>
                  {option.description ? (
                    <span className="mt-0.5 hidden min-w-0 break-words text-[11px] font-normal text-muted-foreground sm:block">
                      {option.description}
                    </span>
                  ) : null}
                </span>
              </span>
              {isBusy ? (
                <Loader2 className="size-4 shrink-0 animate-spin text-primary" />
              ) : isSelected ? (
                <Check className="size-4 shrink-0 text-primary" />
              ) : null}
            </button>
          )
        })}
      </div>
    </div>
  )
}

function ComparisonColumn({
  label,
  title,
  ingredients,
  variant,
}: {
  label: string
  title: string
  ingredients: readonly DuplicateConflictIngredient[]
  variant: "neutral" | "primary"
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-1.5 rounded-xl border p-2.5 sm:gap-2 sm:p-3",
        variant === "primary"
          ? "border-primary/30 bg-primary/5"
          : "border-line bg-bg/70"
      )}
    >
      <span
        className={cn(
          "min-w-0 break-words text-[10px] font-bold uppercase tracking-wider",
          variant === "primary" ? "text-primary" : "text-muted-foreground"
        )}
      >
        {label}
      </span>
      <p className="font-fraunces min-w-0 break-words text-base font-bold leading-snug text-ink">
        {title}
      </p>
      <div className="mt-0.5 flex min-w-0 flex-col gap-1">
        <span className="min-w-0 break-words text-[11px] font-semibold text-muted-foreground">
          Ingrédients ({ingredients.length}) :
        </span>
        {ingredients.length === 0 ? (
          <p className="text-xs italic text-muted-foreground">
            Aucun ingrédient renseigné
          </p>
        ) : (
          <ul className="flex flex-wrap gap-1">
            {ingredients.map((ing, idx) => (
              <li
                key={`${ing.name}-${idx}`}
                className={cn(
                  "max-w-full min-w-0 break-words rounded-md border bg-surface px-1.5 py-0.5 text-[11px] font-medium text-ink",
                  variant === "primary"
                    ? "border-primary/20"
                    : "border-line/70"
                )}
              >
                {ing.quantity ? `${ing.quantity} ` : ""}
                {ing.name}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
