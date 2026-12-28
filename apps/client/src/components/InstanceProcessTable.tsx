import { useState } from 'react'
import { Icon } from '@astryxdesign/core/Icon'
import { IconButton } from '@astryxdesign/core/IconButton'
import { Table, proportional, type TableColumn } from '@astryxdesign/core/Table'
import { formatBytes, type ProcessInfo } from '@multi-awe/shared'
import { visibleProcessRows } from '@/lib/processes'
import { useTranslate } from '@/i18n'

type Row = ReturnType<typeof visibleProcessRows>[number] & { id: string; expanded?: boolean }

export default function InstanceProcessTable({ processes }: { processes: ProcessInfo[] }) {
  const t = useTranslate()
  const [expansion, setExpansion] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const allRows = visibleProcessRows(processes)
  const rows: Row[] = []
  let collapsedDepth = Infinity
  for (const [index, row] of allRows.entries()) {
    if (row.depth > collapsedDepth) continue
    const id = row.process.pid + ':' + row.process.createdAt
    const hasChildren = (allRows[index + 1]?.depth ?? 0) > row.depth
    const expanded = hasChildren ? (expansion.get(id) ?? row.depth === 0) : undefined
    rows.push({ ...row, id, expanded })
    collapsedDepth = expanded === false ? row.depth : Infinity
  }

  const columns: TableColumn<Row>[] = [
    {
      key: 'name', header: t('process.name'), width: proportional(3, { minWidth: 192 }),
      renderCell: ({ process, depth, id, expanded }) => (
        <div className="flex min-w-0 items-center gap-1" style={{ paddingInlineStart: depth * 16 }}>
          {expanded !== undefined ? (
            <IconButton
              label={expanded ? t('process.collapseChildren') : t('process.expandChildren')}
              aria-expanded={expanded}
              variant="ghost" size="sm"
              icon={<Icon icon={expanded ? 'chevronDown' : 'chevronRight'} />}
              onClick={() => setExpansion(previous => new Map(previous).set(id, !expanded))}
            />
          ) : <span className="w-7 shrink-0" aria-hidden="true" />}
          <span className="truncate font-mono text-xs" title={process.name}>{process.name}</span>
        </div>
      ),
    },
    { key: 'pid', header: 'PID', width: proportional(1, { minWidth: 64 }), renderCell: ({ process }) => process.pid },
    {
      key: 'cpu', header: 'CPU', width: proportional(1.5, { minWidth: 96 }),
      renderCell: ({ process }) => process.cpu == null ? '—' : process.cpu.toFixed(1) + '%',
    },
    { key: 'memory', header: t('process.memory'), width: proportional(1.5, { minWidth: 96 }), renderCell: ({ process }) => formatBytes(process.memory) },
  ]

  return (
    <Table aria-label={t('process.instanceProcesses')} className="tabular-nums" density="compact" data={rows} columns={columns}
      idKey={({ id }) => id}
      emptyState={<p className="p-3 text-sm">{t('process.noProcesses')}</p>} />
  )
}
