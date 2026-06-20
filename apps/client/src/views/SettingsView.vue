<script setup lang="ts">
import type { Theme } from '@multi-awe/shared'
import { BotIcon, MonitorIcon, MoonIcon, SettingsIcon, SunIcon } from '@lucide/vue'
import { RouterLink, RouterView, useRoute } from 'vue-router'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { usePreferencesStore } from '@/stores/preferences'
import { useManagerStore } from '@/stores/manager'
import ManagerSettings from '@/components/ManagerSettings.vue'
import { desktop } from '@/services/native'

const route = useRoute()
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
    <nav aria-label="设置分类" class="flex flex-wrap gap-2">
      <Button as-child size="sm" :variant="route.name === 'settings' ? 'secondary' : 'ghost'">
        <RouterLink :to="{ name: 'settings' }"><SettingsIcon data-icon="inline-start" /> 常规</RouterLink>
      </Button>
      <Button as-child size="sm" :variant="route.name === 'assistant-settings' ? 'secondary' : 'ghost'">
        <RouterLink :to="{ name: 'assistant-settings' }"><BotIcon data-icon="inline-start" /> AI 供应商</RouterLink>
      </Button>
    </nav>
    <RouterView v-if="route.name === 'assistant-settings'" />
    <ManagerSettings
      v-else-if="manager.config"
      :key="manager.config.revision"
      :settings="manager.config.settings"
    />
    <p v-else-if="desktop && manager.loading" class="text-sm text-muted-foreground" role="status">
      正在读取本机配置与安装信息…
    </p>
    <Button v-else-if="desktop && manager.error" class="self-start" variant="outline" @click="manager.load()">
      重新读取配置
    </Button>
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
