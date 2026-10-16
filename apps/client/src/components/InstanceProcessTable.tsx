import { useState } from 'react'
import { Icon } from '@astryxdesign/core/Icon'
import { IconButton } from '@astryxdesign/core/IconButton'
import { Table, proportional, type TableColumn } from '@astryxdesign/core/Table'
import { formatBytes, formatRate, type IoSampling, type ProcessInfo } from '@multi-awe/shared'
import { visibleProcessRows } from '@/lib/processes'
import { useTranslate, type Translate } from '@/i18n'

type Row = ReturnType<typeof visibleProcessRows>[number]

export function samplingHint(t: Translate, sampling?: IoSampling) {
  return sampling?.message || t('process.baseline')
}

function rate(t: Translate, value: number | null, kind: 'disk' | 'network', sampling?: IoSampling) {
  if (value != null) {
    const display = formatRate(value)
    return <span title={t(`process.${kind}Rate`, { rate: display })}>{display}</span>
  }
  const text = sampling?.state === 'permissionRequired' ? t('process.permissionRequired') : sampling?.state === 'error' ? t('process.unavailable') : t('process.sampling')
  return <span title={samplingHint(t, sampling)}>{text}</span>
}

export default function InstanceProcessTable({ processes, sampling }: { processes: ProcessInfo[]; sampling?: IoSampling }) {
  const t = useTranslate()
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set())
  const allRows = visibleProcessRows(processes)
  const parents = new Set(allRows.map(({ process }) => process.parentPid))
  const ancestors: number[] = []
  const rows = allRows.filter(({ depth, process }) => {
    ancestors.length = depth
    const visible = ancestors.every(pid => !collapsed.has(pid))
    ancestors.push(process.pid)
    return visible
  })

  function toggle(pid: number) {
    setCollapsed(previous => {
      const next = new Set(previous)
      if (next.has(pid)) next.delete(pid)
      else next.add(pid)
      return next
    })
  }

  const columns: TableColumn<Row>[] = [
    {
      key: 'name', header: t('process.name'), width: proportional(3, { minWidth: 192 }),
      renderCell: ({ process, depth }) => (
        <div className="flex min-w-0 items-center gap-1" style={{ paddingInlineStart: depth * 16 }}>
          {parents.has(process.pid) ? (
            <IconButton
              label={collapsed.has(process.pid) ? t('process.expandChildren') : t('process.collapseChildren')}
              aria-expanded={!collapsed.has(process.pid)}
              variant="ghost" size="sm"
              icon={<Icon icon={collapsed.has(process.pid) ? 'chevronRight' : 'chevronDown'} />}
              onClick={() => toggle(process.pid)}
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
    {
      key: 'disk', header: <span title={t('process.diskHelp')}>{t('process.disk')}</span>,
      width: proportional(1.5, { minWidth: 96 }), renderCell: ({ process }) => rate(t, process.disk, 'disk', sampling),
    },
    {
      key: 'network', header: <span title={t('process.networkHelp')}>{t('process.network')}</span>,
      width: proportional(1.5, { minWidth: 96 }), renderCell: ({ process }) => rate(t, process.network, 'network', sampling),
    },
  ]

  return (
    <Table aria-label={t('process.instanceProcesses')} className="tabular-nums" density="compact" data={rows} columns={columns}
      idKey={({ process }) => process.pid + ':' + process.createdAt}
      emptyState={<p className="p-3 text-sm">{t('process.noProcesses')}</p>} />
  )
}
