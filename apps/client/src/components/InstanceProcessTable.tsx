import { useState } from 'react'
import { Icon } from '@astryxdesign/core/Icon'
import { IconButton } from '@astryxdesign/core/IconButton'
import { Table, proportional, type TableColumn } from '@astryxdesign/core/Table'
import { formatBytes, formatRate, type IoSampling, type ProcessInfo } from '@multi-awe/shared'
import { visibleProcessRows } from '@/lib/processes'

type Row = ReturnType<typeof visibleProcessRows>[number]

export function samplingHint(sampling?: IoSampling) {
  return sampling?.message || '首次采样正在建立基线，请稍候。'
}

function rate(value: number | null, description: string, sampling?: IoSampling) {
  if (value != null) return <span title={description + formatRate(value)}>{formatRate(value)}</span>
  const text = sampling?.state === 'permissionRequired' ? '需权限' : sampling?.state === 'error' ? '不可用' : '采样中'
  return <span title={samplingHint(sampling)}>{text}</span>
}

export default function InstanceProcessTable({ processes, sampling }: { processes: ProcessInfo[]; sampling?: IoSampling }) {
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
      key: 'name', header: '名称', width: proportional(3, { minWidth: 192 }),
      renderCell: ({ process, depth }) => (
        <div className="flex min-w-0 items-center gap-1" style={{ paddingInlineStart: depth * 16 }}>
          {parents.has(process.pid) ? (
            <IconButton
              label={collapsed.has(process.pid) ? '展开子进程' : '折叠子进程'}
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
    { key: 'memory', header: '内存', width: proportional(1.5, { minWidth: 96 }), renderCell: ({ process }) => formatBytes(process.memory) },
    {
      key: 'disk', header: <span title="进程实际磁盘读取与写入的合计速率">磁盘</span>,
      width: proportional(1.5, { minWidth: 96 }), renderCell: ({ process }) => rate(process.disk, '读取＋写入：', sampling),
    },
    {
      key: 'network', header: <span title="进程 TCP/UDP（IPv4/IPv6）发送与接收的合计速率">网络</span>,
      width: proportional(1.5, { minWidth: 96 }), renderCell: ({ process }) => rate(process.network, '发送＋接收：', sampling),
    },
  ]

  return (
    <Table aria-label="实例进程" className="tabular-nums" density="compact" data={rows} columns={columns}
      idKey={({ process }) => process.pid + ':' + process.createdAt}
      emptyState={<p className="p-3 text-sm">暂无已识别进程</p>} />
  )
}
