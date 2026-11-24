<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronRightIcon } from '@lucide/vue'
import { formatBytes, formatRate, type IoSampling, type ProcessInfo } from '@multi-awe/shared'
import { Button } from '@/components/ui/button'
import { Table, TableHeader, TableHead, TableBody, TableRow, TableCell } from '@/components/ui/table'
import { visibleProcessRows } from '@/lib/processes'

const props = defineProps<{ processes: ProcessInfo[]; sampling?: IoSampling }>()
const collapsed = ref(new Set<number>())
const allRows = computed(() => visibleProcessRows(props.processes))
const parentIds = computed(() => new Set(allRows.value.map(({ process }) => process.parentPid)))
const rows = computed(() => {
  const result: typeof allRows.value = []
  const ancestors: number[] = []
  for (const row of allRows.value) {
    while (ancestors.length > row.depth) ancestors.pop()
    if (row.depth === 0 || ancestors.every((pid) => !collapsed.value.has(pid))) result.push(row)
    ancestors[row.depth] = row.process.pid
  }
  return result
})
const samplingHint = computed(() => props.sampling?.message || '首次采样正在建立基线，请稍候。')
function ioValue(value: number | null | undefined) {
  if (value != null) return formatRate(value)
  if (props.sampling?.state === 'permissionRequired') return '需权限'
  if (props.sampling?.state === 'error') return '不可用'
  return '采样中'
}
function toggle(pid: number) {
  const next = new Set(collapsed.value)
  if (next.has(pid)) next.delete(pid)
  else next.add(pid)
  collapsed.value = next
}
</script>

<template>
  <Table class="min-w-[40rem] table-fixed">
    <TableHeader>
      <TableRow>
        <TableHead class="w-[30%]">名称</TableHead>
        <TableHead class="w-[10%] text-left">PID</TableHead>
        <TableHead class="w-[15%] text-left">CPU</TableHead>
        <TableHead class="w-[15%] text-left">内存</TableHead>
        <TableHead class="w-[15%] text-left" title="进程实际磁盘读取与写入的合计速率">磁盘</TableHead>
        <TableHead class="w-[15%] text-left" title="进程 TCP/UDP（IPv4/IPv6）发送与接收的合计速率">网络</TableHead>
      </TableRow>
    </TableHeader>
    <TableBody>
      <TableRow v-for="{ process, depth } in rows" :key="`${process.pid}:${process.createdAt}`">
        <TableCell>
          <div class="flex min-w-0 items-center gap-1" :style="{ paddingInlineStart: `${depth * 16}px` }">
            <Button
              v-if="parentIds.has(process.pid)"
              type="button"
              variant="ghost"
              size="icon-xs"
              :aria-expanded="!collapsed.has(process.pid)"
              :aria-label="collapsed.has(process.pid) ? '展开子进程' : '折叠子进程'"
              @click="toggle(process.pid)"
            >
              <ChevronRightIcon data-icon="inline-start" class="group-aria-expanded/button:rotate-90" aria-hidden="true" />
            </Button>
            <span v-else class="size-6 shrink-0" aria-hidden="true" />
            <span :title="process.name" class="min-w-0 truncate font-mono text-xs">
              {{ process.name }}
            </span>
          </div>
        </TableCell>
        <TableCell class="text-left font-mono text-xs tabular-nums">{{ process.pid }}</TableCell>
        <TableCell class="text-left tabular-nums">
          <span class="inline-block min-w-[7ch]">{{ process.cpu == null ? '—' : process.cpu.toFixed(1) + '%' }}</span>
        </TableCell>
        <TableCell class="text-left tabular-nums">
          <span class="inline-block min-w-[9ch]">{{ formatBytes(process.memory) }}</span>
        </TableCell>
        <TableCell class="text-left tabular-nums">
          <span class="block truncate" :title="process.disk == null ? samplingHint : `读取＋写入：${formatRate(process.disk)}`">{{ ioValue(process.disk) }}</span>
        </TableCell>
        <TableCell class="text-left tabular-nums">
          <span class="block truncate" :title="process.network == null ? samplingHint : `发送＋接收：${formatRate(process.network)}`">{{ ioValue(process.network) }}</span>
        </TableCell>
      </TableRow>
      <TableRow v-if="!rows.length">
        <TableCell :colspan="6" class="h-24 text-left text-muted-foreground">暂无已识别进程</TableCell>
      </TableRow>
    </TableBody>
  </Table>
</template>
