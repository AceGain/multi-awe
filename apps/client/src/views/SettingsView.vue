<script setup lang="ts">
import type { Theme } from '@multi-awe/shared'
import { MonitorIcon, MoonIcon, SunIcon } from '@lucide/vue'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { usePreferencesStore } from '@/stores/preferences'
import { useManagerStore } from '@/stores/manager'
import ManagerSettings from '@/components/ManagerSettings.vue'

const preferences = usePreferencesStore()
const manager = useManagerStore()
const themeOptions: { value: Theme; label: string; icon: typeof MonitorIcon }[] = [
  { value: 'auto', label: '跟随系统', icon: MonitorIcon },
  { value: 'light', label: '浅色', icon: SunIcon },
  { value: 'dark', label: '深色', icon: MoonIcon },
]

function updateTheme(value: unknown) {
  if (value !== undefined && value !== '') preferences.setTheme(value)
}
</script>

<template>
  <section aria-label="应用设置" class="flex max-w-4xl flex-col gap-4">
    <ManagerSettings
      v-if="manager.config"
      :key="manager.config.revision"
      :settings="manager.config.settings"
    />
    <section v-else aria-label="外观" class="flex flex-col gap-3">
      <h2 class="text-sm font-medium">外观</h2>
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        :model-value="preferences.theme"
        aria-label="界面主题"
        @update:model-value="updateTheme"
      >
        <ToggleGroupItem
          v-for="option in themeOptions"
          :key="option.value"
          :value="option.value"
          :aria-label="option.label"
        >
          <component :is="option.icon" />
          {{ option.label }}
        </ToggleGroupItem>
      </ToggleGroup>
    </section>
  </section>
</template>
