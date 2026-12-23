"use client"

import { useRef, useState } from "react"
import { Check, Copy, Download, FileJson, FileText } from "lucide-react"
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
  buildExportFilename,
  serializeMealsToJson,
  serializeMealsToText,
} from "@/lib/domain/meals-export"
import type { MealWithIngredients } from "@/lib/domain/meals"

export type IdeasExportDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  meals: MealWithIngredients[]
  isFamilyMode: boolean
  scopeDisplayName?: string
}

function downloadTextFile(
  content: string,
  filename: string,
  mimeType: string
): void {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

export function IdeasExportDialog({
  open,
  onOpenChange,
  meals,
  isFamilyMode,
  scopeDisplayName,
}: IdeasExportDialogProps) {
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<number | undefined>(undefined)

  const scope = isFamilyMode ? "family" : "personal"
  const trimmedScopeName = scopeDisplayName?.trim()
  const scopeLabel = isFamilyMode
    ? trimmedScopeName
      ? `Carnet du groupe · ${trimmedScopeName}`
      : "Carnet du groupe"
    : "Carnet personnel"

  function handleDownloadJson() {
    const content = serializeMealsToJson(meals, {
      scope,
      scopeName: trimmedScopeName,
    })
    const filename = buildExportFilename("json", {
      scope,
      scopeName: trimmedScopeName,
    })
    downloadTextFile(content, filename, "application/json;charset=utf-8")
    toast.success(`Sauvegarde téléchargée (${filename})`)
  }

  function handleDownloadText() {
    const content = serializeMealsToText(meals, {
      scope,
      scopeName: trimmedScopeName,
    })
    const filename = buildExportFilename("txt", {
      scope,
      scopeName: trimmedScopeName,
    })
    downloadTextFile(content, filename, "text/plain;charset=utf-8")
    toast.success(`Carnet texte téléchargé (${filename})`)
  }

  async function handleCopyText() {
    const content = serializeMealsToText(meals, {
      scope,
      scopeName: trimmedScopeName,
    })
    try {
      await navigator.clipboard.writeText(content)
      setCopied(true)
      toast.success("Carnet copié dans le presse-papiers")
      window.clearTimeout(copyTimerRef.current)
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error("Impossible de copier dans le presse-papiers.")
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          window.clearTimeout(copyTimerRef.current)
          setCopied(false)
        }
        onOpenChange(next)
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="pr-8">
          <div className="flex items-center gap-2.5">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Download className="size-4" />
            </div>
            <div className="min-w-0">
              <DialogTitle className="font-fraunces text-lg text-ink">
                Exporter mes idées
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                {meals.length} plat{meals.length > 1 ? "s" : ""} · {scopeLabel}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          {/* Carte 1 : Sauvegarde JSON */}
          <div className="flex flex-col gap-3 rounded-2xl border border-line bg-bg/70 p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <FileJson className="size-4" />
                </span>
                <div>
                  <h3 className="font-fraunces text-sm font-bold text-ink">
                    Sauvegarde complète (.json)
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Conserve titres, ingrédients et quantités pour réimporter
                    votre carnet plus tard.
                  </p>
                </div>
              </div>
              <span className="shrink-0 rounded-full border border-primary/25 bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
                Réimportable
              </span>
            </div>

            <Button
              type="button"
              onClick={handleDownloadJson}
              disabled={meals.length === 0}
              className="tap-press min-h-11 w-full gap-2 rounded-xl"
            >
              <Download className="size-4" />
              <span>Télécharger .json</span>
            </Button>
          </div>

          {/* Carte 2 : Carnet texte lisible */}
          <div className="flex flex-col gap-3 rounded-2xl border border-line bg-bg/70 p-4">
            <div className="flex items-start gap-2">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-muted text-ink">
                <FileText className="size-4" />
              </span>
              <div>
                <h3 className="font-fraunces text-sm font-bold text-ink">
                  Carnet lisible (.txt)
                </h3>
                <p className="text-xs text-muted-foreground">
                  Format clair à lire, partager ou imprimer avec la liste des
                  ingrédients par plat.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={handleDownloadText}
                disabled={meals.length === 0}
                className="tap-press min-h-11 flex-1 gap-2 rounded-xl border-line bg-surface"
              >
                <Download className="size-4" />
                <span>Télécharger .txt</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={handleCopyText}
                disabled={meals.length === 0}
                className="tap-press min-h-11 shrink-0 gap-1.5 rounded-xl border-line bg-surface px-3.5"
              >
                {copied ? (
                  <Check className="size-4 text-primary" />
                ) : (
                  <Copy className="size-4" />
                )}
                <span>{copied ? "Copié" : "Copier"}</span>
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
