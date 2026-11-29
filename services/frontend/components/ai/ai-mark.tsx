"use client"

import { useId, type ComponentProps, type ReactNode } from "react"
import { Button, type ButtonProps } from "@/components/panelui/button"
import { ago } from "@/lib/relative-time"
import { cn } from "@/lib/utils"

/**
 * The one mark for AI-written content and AI actions: a single filled four-point star in the AI gradient.
 * Filled and coloured, so it reads as a signature next to the outline icons rather than one more tool.
 */
export function AIMark({ className, ...props }: ComponentProps<"svg">) {
  // Its own violet-to-blue, from `--ai-from`/`--ai-to`: recognisable at 14px and never mistaken
  // for a status colour, which are all flat.
  const gradient = `ai-mark-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" data-ai-mark="" className={cn("size-3.5 shrink-0", className)} {...props}>
      <defs>
        <linearGradient id={gradient} x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0" style={{ stopColor: "var(--ai-from)" }} />
          <stop offset="1" style={{ stopColor: "var(--ai-to)" }} />
        </linearGradient>
      </defs>
      <path fill={`url(#${gradient})`} d="M12 2.5c.75 5.2 4.3 8.75 9.5 9.5-5.2.75-8.75 4.3-9.5 9.5-.75-5.2-4.3-8.75-9.5-9.5 5.2-.75 8.75-4.3 9.5-9.5Z" />
    </svg>
  )
}

/** An action that runs the model. Same shape everywhere: outline, small, the mark, a short verb. */
export function AIButton({ children, size = "sm", variant = "outline", ...props }: ButtonProps & { children: ReactNode }) {
  return (
    <Button type="button" size={size} variant={variant} {...props}>
      <AIMark className="text-muted-foreground" />
      {children}
    </Button>
  )
}

/** Where AI text came from, and whether it still matches the data beside it. */
export function AIAttribution({ model, generatedAt, stale, staleText = "Data changed since this was written; refresh it before relying on it.", children }: {
  model?: string
  generatedAt?: string
  stale?: boolean
  staleText?: string
  children?: ReactNode
}) {
  return (
    <p className="text-xs text-muted-foreground">
      {[model, generatedAt && ago(generatedAt)].filter(Boolean).join(" · ")}
      {children}
      {stale && <span className="text-warning"> · {staleText}</span>}
    </p>
  )
}

/** A block of AI-written prose inside a surface: the mark, the text, then where it came from. */
export function AIInsight({ children, model, generatedAt, stale, staleText, className }: {
  children: ReactNode
  model?: string
  generatedAt?: string
  stale?: boolean
  staleText?: string
  className?: string
}) {
  return (
    <div className={cn("flex gap-2.5", className)}>
      <AIMark className="mt-[3px] text-muted-foreground" />
      <div className="min-w-0 space-y-1">
        <div className="text-sm leading-6">{children}</div>
        {(model || generatedAt || stale) && <AIAttribution model={model} generatedAt={generatedAt} stale={stale} staleText={staleText} />}
      </div>
    </div>
  )
}
