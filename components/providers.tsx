"use client"

import { ThemeProvider } from "next-themes"
import { Toaster } from "@/components/ui/sonner"

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false}>
      {children}
      <Toaster
        position="bottom-center"
        offset="1.25rem"
        mobileOffset={{ bottom: "calc(5.25rem + env(safe-area-inset-bottom))" }}
      />
    </ThemeProvider>
  )
}
