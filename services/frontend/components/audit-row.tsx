import { HugeiconsIcon } from "@hugeicons/react"
import { ArrowRight01Icon } from "@hugeicons/core-free-icons"
import { Table } from "@/components/panelui/table"
import { Badge } from "@/components/panelui/badge"
import { Button } from "@/components/panelui/button"
import { actionLabel, actorLabel, dateLabel, eventStatus, words, type AuditEvent } from "@/lib/audit"

export function AuditColumnHeader() {
  return <Table.Header><Table.Row>
    <Table.Head>Event</Table.Head>
    <Table.Head className="hidden md:table-cell">Target</Table.Head>
    <Table.Head className="hidden md:table-cell">Actor</Table.Head>
    <Table.Head align="end" className="hidden md:table-cell">When</Table.Head>
    <Table.Head><span className="sr-only">Details</span></Table.Head>
  </Table.Row></Table.Header>
}

export function AuditRow({ event, onSelect }: { event: AuditEvent; onSelect: (event: AuditEvent) => void }) {
  const target = event.resourceName || event.resourceId || words(event.resourceType) || "Instance"
  const status = eventStatus(event.action)
  return <Table.Row>
    <Table.Cell className="whitespace-normal">
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{actionLabel(event.action)}</span>
        {status && <Badge variant={status.variant}>{status.label}</Badge>}
        <span className="break-all text-sm md:hidden">{target}</span>
      </span>
      <span className="block text-xs text-muted-foreground md:hidden">{actorLabel(event)} · <time dateTime={event.createdAt}>{dateLabel(event.createdAt)}</time></span>
    </Table.Cell>
    <Table.Cell className="hidden break-all md:table-cell">{target}</Table.Cell>
    <Table.Cell className="hidden md:table-cell">{actorLabel(event)}</Table.Cell>
    <Table.Cell align="end" className="hidden whitespace-nowrap text-xs text-muted-foreground md:table-cell"><time dateTime={event.createdAt}>{dateLabel(event.createdAt)}</time></Table.Cell>
    <Table.Cell><Button variant="outline" size="icon-sm" onClick={() => onSelect(event)} aria-label={`View event ${event.id}: ${actionLabel(event.action)} by ${actorLabel(event)}`}><HugeiconsIcon icon={ArrowRight01Icon} className="size-4" aria-hidden="true" /></Button></Table.Cell>
  </Table.Row>
}
