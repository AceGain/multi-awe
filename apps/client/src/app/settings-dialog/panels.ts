import { ClockIcon, Cog6ToothIcon, PaintBrushIcon, SparklesIcon } from '@heroicons/react/24/outline'
import type { SettingsSection } from '@/stores/settings-dialog'

export const panels = {
  appearance: { label: '外观', icon: PaintBrushIcon, description: '选择界面的配色方式。' },
  general: { label: '常规', icon: Cog6ToothIcon, description: '管理实例的默认资料位置、代理和窗口行为。' },
  maintenance: { label: '登录维护', icon: ClockIcon, description: '为 ChatGPT 和 Antigravity 实例安排登录维护。计划在 MultiAWE 打开或驻留托盘时执行。' },
  agent: { label: '助手', icon: SparklesIcon, description: '配置助手目录、AI 供应商和网页搜索。' },
} as const satisfies Record<SettingsSection, { label: string; icon: typeof PaintBrushIcon; description: string }>

export const sectionIds = Object.keys(panels) as SettingsSection[]
