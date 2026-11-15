import type { ProcessInfo } from '@multi-awe/shared'

export function visibleProcessRows(processes: readonly ProcessInfo[]) {
  const sorted = processes
    .filter((process) => process.role !== 'helper')
    .sort((a, b) => a.pid - b.pid)
  const ids = new Set(sorted.map((process) => process.pid))
  const mains = sorted.filter((process) => process.role === 'main')
  const roots = mains.length ? mains : sorted.filter((process) => !ids.has(process.parentPid))
  const seen = new Set<number>()
  const children = new Map<number, ProcessInfo[]>()
  for (const process of sorted) {
    const list = children.get(process.parentPid) ?? []
    list.push(process)
    children.set(process.parentPid, list)
  }
  const rows: { process: ProcessInfo; depth: number }[] = []

  function append(process: ProcessInfo, depth: number) {
    if (seen.has(process.pid)) return
    seen.add(process.pid)
    rows.push({ process, depth })
    for (const child of children.get(process.pid) ?? []) append(child, depth + 1)
  }
  for (const root of roots) append(root, 0)
  // Keep disconnected/cyclic records visible as additional roots.
  for (const process of sorted) append(process, 0)
  return rows
}
