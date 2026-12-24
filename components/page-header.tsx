import Link from "next/link"
import { ArrowLeft } from "lucide-react"
import { WorkspaceSwitcher } from "@/components/workspace-switcher"
export function PageHeader({
  title,
  actions,
  backHref,
  backLabel = "Retour",
  showWorkspace = true,
}: {
  title: string
  actions?: React.ReactNode
  backHref?: string
  backLabel?: string
  hideAccount?: boolean
  showWorkspace?: boolean
}) {
  const isRootPage = !backHref && showWorkspace && title !== "Compte"

  return (
    <header className="flex min-h-14 w-full min-w-0 items-center justify-between gap-2 overflow-x-clip border-b border-line bg-bg px-3.5 py-2.5 sm:px-4 md:px-8 md:py-3.5">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {backHref ? (
          <Link
            href={backHref}
            prefetch={true}
            className="tap-press inline-flex size-9 shrink-0 items-center justify-center rounded-xl border border-line bg-surface text-ink hover:bg-muted shadow-2xs transition-colors"
            aria-label={backLabel}
          >
            <ArrowLeft className="size-4.5" />
          </Link>
        ) : null}
        <h1 className="truncate font-sans text-lg font-bold tracking-tight text-ink sm:text-2xl md:text-3xl">
          {title}
        </h1>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        {isRootPage ? (
          <WorkspaceSwitcher compact className="max-w-[8.5rem] shrink-0 md:hidden" />
        ) : null}
        {actions ? (
          <div className="flex shrink-0 items-center gap-1.5">
            {actions}
          </div>
        ) : null}
      </div>
    </header>
  )
}
