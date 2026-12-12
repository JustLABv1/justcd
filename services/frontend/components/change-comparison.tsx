import type { ReactNode } from "react"

export function ChangeComparison({ before, after, rows }: {
  before: string
  after: string
  rows: { label: string; from: ReactNode; to: ReactNode }[]
}) {
  return <dl className="divide-y rounded-xl border px-3 text-sm [overflow-wrap:anywhere]">
    {rows.map(({ label, from, to }) => <div key={label} className="py-3">
      <dt className="mb-2 font-medium">{label}</dt>
      <dd className="grid grid-cols-2 divide-x">
        <div className="min-w-0 pr-3"><span className="mb-1 block text-xs text-muted-foreground">{before}</span>{from}</div>
        <div className="min-w-0 pl-3"><span className="mb-1 block text-xs text-muted-foreground">{after}</span>{to}</div>
      </dd>
    </div>)}
  </dl>
}
