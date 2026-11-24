<script setup lang="ts">
import { BotIcon, MonitorIcon, MoonIcon, PaintbrushIcon, SettingsIcon, SunIcon, XIcon } from '@lucide/vue'
import { computed, defineAsyncComponent, useId } from 'vue'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Sidebar, SidebarContent, SidebarGroup, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import ManagerSettings from '@/components/ManagerSettings.vue'
import { desktop } from '@/services/native'
import { useManagerStore } from '@/stores/manager'
import { usePreferencesStore } from '@/stores/preferences'
import { useSettingsDialogStore, type SettingsSection } from '@/stores/settings-dialog'

const AssistantSettings = defineAsyncComponent(() => import('@/components/assistant/AssistantSettings.vue'))
const manager = useManagerStore()
const preferences = usePreferencesStore()
const settings = useSettingsDialogStore()
const sectionTitleId = useId()
const themeLabelId = useId()

const sections = {
  appearance: { label: '外观', icon: PaintbrushIcon },
  general: { label: '常规', icon: SettingsIcon },
  agent: { label: 'Agent', icon: BotIcon },
} satisfies Record<SettingsSection, { label: string; icon: typeof SettingsIcon }>
const themes = [
  { value: 'auto', label: '跟随系统', icon: MonitorIcon },
  { value: 'light', label: '浅色', icon: SunIcon },
  { value: 'dark', label: '深色', icon: MoonIcon },
]
const configError = computed(() => manager.error && (!manager.config || manager.errorCode === 'CONFIG_CORRUPT'))

function updateTheme(value: unknown) {
  if (value !== 'auto' && value !== 'light' && value !== 'dark') return
  if (value === preferences.theme || manager.busy.settings) return
  if (manager.config) {
    void manager.saveSettings({ ...manager.config.settings, theme: value })
  } else {
    preferences.setTheme(value)
  }
}
</script>

<template>
  <Dialog v-model:open="settings.open">
    <DialogContent
      :show-close-button="false"
      class="h-[min(40rem,calc(100svh-2rem))] grid-cols-1 grid-rows-[auto_auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:max-w-[min(54rem,calc(100%-2rem))] sm:grid-cols-[11rem_minmax(0,1fr)] sm:grid-rows-[auto_minmax(0,1fr)]"
    >
      <DialogTitle class="sr-only">设置</DialogTitle>
      <DialogDescription class="sr-only">管理外观、常规选项和 Agent 配置。</DialogDescription>

      <header class="row-start-1 flex min-w-0 items-center justify-between gap-2 border-b py-2 pr-3 pl-4 sm:col-start-2 sm:pl-6">
        <Breadcrumb aria-label="当前设置分类">
          <BreadcrumbList>
            <BreadcrumbItem>设置</BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage :id="sectionTitleId">{{ sections[settings.section].label }}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        <DialogClose as-child>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="关闭设置" title="关闭设置">
            <XIcon aria-hidden="true" />
          </Button>
        </DialogClose>
      </header>

      <Sidebar
        collapsible="none"
        class="row-start-2 min-w-0 w-full border-sidebar-border border-b sm:col-start-1 sm:row-span-2 sm:row-start-1 sm:border-r sm:border-b-0"
      >
        <SidebarContent>
          <SidebarGroup>
            <nav aria-label="设置分类">
              <SidebarMenu class="flex-row sm:flex-col">
                <SidebarMenuItem v-for="(item, section) in sections" :key="section" class="min-w-0 flex-1 sm:flex-none">
                  <SidebarMenuButton
                    type="button"
                    class="justify-center sm:justify-start"
                    :is-active="settings.section === section"
                    :aria-current="settings.section === section ? 'true' : undefined"
                    @click="settings.section = section"
                  >
                    <component :is="item.icon" aria-hidden="true" />
                    <span>{{ item.label }}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </nav>
          </SidebarGroup>
        </SidebarContent>
      </Sidebar>

      <section
        :key="settings.section"
        :aria-labelledby="sectionTitleId"
        class="@container/settings row-start-3 min-h-0 min-w-0 overflow-y-auto overscroll-contain scroll-pb-20 px-4 py-4 sm:col-start-2 sm:row-start-2 sm:px-6"
      >
        <FieldGroup v-if="settings.section === 'appearance'">
          <Field orientation="responsive">
            <FieldLabel :id="themeLabelId">界面主题</FieldLabel>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              class="max-w-full flex-wrap"
              :model-value="preferences.theme"
              :disabled="!!manager.busy.settings || (desktop && manager.loading && !manager.config)"
              :aria-labelledby="themeLabelId"
              @update:model-value="updateTheme"
            >
              <ToggleGroupItem v-for="item in themes" :key="item.value" :value="item.value">
                <component :is="item.icon" data-icon="inline-start" />
                {{ item.label }}
              </ToggleGroupItem>
            </ToggleGroup>
          </Field>
        </FieldGroup>

        <template v-else-if="settings.section === 'general'">
          <p v-if="!desktop" class="text-sm text-muted-foreground">请在桌面应用中管理本机设置。</p>
          <Alert v-else-if="configError" variant="destructive">
            <AlertTitle>配置读取失败</AlertTitle>
            <AlertDescription class="flex flex-col items-start gap-2">
              <p class="whitespace-pre-wrap break-all">{{ manager.error }}</p>
              <div class="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" :disabled="manager.loading" @click="manager.load()">重新读取</Button>
                <Button
                  v-if="manager.errorCode === 'CONFIG_CORRUPT' && manager.backupAvailable"
                  size="sm"
                  :disabled="manager.loading"
                  @click="manager.load('restore')"
                >从备份恢复，保留原文件</Button>
              </div>
            </AlertDescription>
          </Alert>
          <ManagerSettings v-else-if="manager.config" :key="manager.config.revision" :settings="manager.config.settings" />
          <p v-else-if="manager.loading" class="text-sm text-muted-foreground" role="status">正在读取本机配置与安装信息…</p>
        </template>

        <AssistantSettings v-else />
      </section>
    </DialogContent>
  </Dialog>
</template>
