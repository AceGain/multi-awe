import type { ProcessInfo } from '@multi-awe/shared'

export function visibleProcessRows(processes: readonly ProcessInfo[]) {
  const sorted = processes
    .filter((process) => process.role !== 'helper')
    .sort((a, b) => a.pid - b.pid)
  const ids = new Set(sorted.map((process) => process.pid))
  const mains = sorted.filter((process) => process.role === 'main')
  const roots = mains.length ? mains : sorted.filter((process) => !ids.has(process.parentPid))
  const rootIds = new Set(roots.map((process) => process.pid))
  const seen = new Set<number>()
  const rows: { process: ProcessInfo; depth: number }[] = []

  for (const root of roots) {
    if (seen.has(root.pid)) continue
    seen.add(root.pid)
    rows.push({ process: root, depth: 0 })
    for (const child of sorted) {
      if (child.parentPid !== root.pid || seen.has(child.pid) || rootIds.has(child.pid)) continue
      seen.add(child.pid)
      rows.push({ process: child, depth: 1 })
    }
  }
  return rows
}
