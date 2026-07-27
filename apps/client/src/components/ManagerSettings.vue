<script setup lang="ts">
import { useForm } from '@tanstack/vue-form'
import { SettingsSchema, type Settings } from '@multi-awe/shared'
import { invoke } from '@tauri-apps/api/core'
import { FolderOpenIcon, RefreshCwIcon } from '@lucide/vue'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import ProxyFields from '@/components/ProxyFields.vue'
import { useManagerStore } from '@/stores/manager'
import { usePreferencesStore } from '@/stores/preferences'
import { chooseDirectory } from '@/services/native'

const props = defineProps<{ settings: Settings }>()
const manager = useManagerStore()
const preferences = usePreferencesStore()
const form = useForm({
  defaultValues: structuredClone(JSON.parse(JSON.stringify(props.settings))) as Settings,
  validators: { onSubmit: SettingsSchema },
  onSubmit: async ({ value }) => {
    await manager.saveSettings(value)
  },
})
async function browse() {
  try {
    const root = await chooseDirectory()
    if (root) form.setFieldValue('defaultRoot', root)
  } catch (reason) {
    manager.report(reason)
  }
}
function theme(value: unknown) {
  if (value === 'auto' || value === 'light' || value === 'dark') {
    form.setFieldValue('theme', value)
    preferences.setTheme(value)
  }
}
</script>

<template>
  <form
    id="manager-settings"
    class="flex flex-col gap-4"
    @submit.prevent.stop="form.handleSubmit()"
  >
    <Teleport to="#page-actions">
      <Button size="sm" type="submit" form="manager-settings" :disabled="manager.busy.settings">
        {{ manager.busy.settings ? '保存中…' : '保存设置' }}
      </Button>
    </Teleport>
    <section aria-labelledby="settings-data-heading" class="min-w-0 border">
      <header class="border-b px-3 py-2">
        <h2 id="settings-data-heading" class="text-sm font-medium">资料与网络</h2>
      </header>
      <div class="p-3">
        <FieldGroup class="gap-4">
          <form.Field name="defaultRoot" v-slot="{ field }">
            <Field
              orientation="responsive"
              class="@md/field-group:*:data-[slot=field-label]:w-28 @md/field-group:*:data-[slot=field-label]:flex-none"
              :data-invalid="field.state.meta.errors.length > 0"
            >
              <FieldLabel for="default-root">默认资料根目录</FieldLabel>
              <FieldContent class="min-w-0">
                <InputGroup>
                  <InputGroupInput
                    id="default-root"
                    :model-value="field.state.value"
                    :aria-invalid="field.state.meta.errors.length > 0"
                    @update:model-value="
                      (value: string | number) => field.handleChange(String(value))
                    "
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton type="button" aria-label="选择默认资料目录" @click="browse">
                      <FolderOpenIcon />
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
                <FieldDescription>默认目录与代理仅用于新建实例。</FieldDescription>
                <FieldError :errors="field.state.meta.errors" />
              </FieldContent>
            </Field>
          </form.Field>
          <form.Field name="defaultProxy" v-slot="{ field }">
            <ProxyFields
              compact
              :model-value="field.state.value"
              :errors="
                field.state.meta.errors.map((error) =>
                  typeof error === 'string' ? error : (error?.message ?? '代理配置无效'),
                )
              "
              id="default-proxy"
              @update:model-value="(value) => field.handleChange(value)"
            />
          </form.Field>
        </FieldGroup>
      </div>
    </section>
    <section aria-labelledby="settings-window-heading" class="min-w-0 border">
      <header class="border-b px-3 py-2">
        <h2 id="settings-window-heading" class="text-sm font-medium">外观与窗口</h2>
      </header>
      <div class="p-3">
        <FieldGroup class="gap-4">
          <form.Field name="theme" v-slot="{ field }">
            <Field
              orientation="responsive"
              class="@md/field-group:*:data-[slot=field-label]:w-28 @md/field-group:*:data-[slot=field-label]:flex-none"
            >
              <FieldLabel id="theme-label">界面主题</FieldLabel>
              <FieldContent class="min-w-0">
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  :model-value="field.state.value"
                  aria-labelledby="theme-label"
                  @update:model-value="theme"
                >
                  <ToggleGroupItem value="auto">跟随系统</ToggleGroupItem>
                  <ToggleGroupItem value="light">浅色</ToggleGroupItem>
                  <ToggleGroupItem value="dark">深色</ToggleGroupItem>
                </ToggleGroup>
              </FieldContent>
            </Field>
          </form.Field>
          <form.Field name="closeBehavior" v-slot="{ field }">
            <Field
              orientation="responsive"
              class="@md/field-group:*:data-[slot=field-label]:w-28 @md/field-group:*:data-[slot=field-label]:flex-none"
            >
              <FieldLabel id="close-label">关闭窗口时</FieldLabel>
              <FieldContent class="min-w-0">
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  :model-value="field.state.value"
                  aria-labelledby="close-label"
                  @update:model-value="
                    (value) => {
                      if (value) field.handleChange(value as Settings['closeBehavior'])
                    }
                  "
                >
                  <ToggleGroupItem value="tray">隐藏到托盘</ToggleGroupItem>
                  <ToggleGroupItem value="exit">退出管理器</ToggleGroupItem>
                </ToggleGroup>
                <FieldDescription
                  >退出管理器后，运行中的独立实例仍可通过托盘打开。点击 MultiAWE 图标可恢复已隐藏的窗口。</FieldDescription
                >
              </FieldContent>
            </Field>
          </form.Field>
        </FieldGroup>
      </div>
    </section>
    <section aria-labelledby="settings-environment-heading" class="min-w-0 border">
      <header class="border-b px-3 py-2">
        <h2 id="settings-environment-heading" class="text-sm font-medium">本机环境</h2>
      </header>
      <div class="flex flex-col gap-3 p-3">
        <dl class="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
          <dt class="text-muted-foreground">ChatGPT</dt>
          <dd>{{ manager.installation?.version ?? '未检测到' }}</dd>
          <dt class="text-muted-foreground">OpenCode</dt>
          <dd>{{ manager.opencodeInstallation?.version ?? '未检测到' }}（实验性）</dd>
          <dt v-if="manager.opencodeInstallation" class="text-muted-foreground">OpenCode 路径</dt>
          <dd v-if="manager.opencodeInstallation" class="break-all select-text">{{ manager.opencodeInstallation.path }}</dd>
          <dt class="text-muted-foreground">管理器数据</dt>
          <dd class="break-all select-text">{{ manager.dataDir }}</dd>
          <dt v-if="manager.installation" class="text-muted-foreground">应用路径</dt>
          <dd v-if="manager.installation" class="break-all select-text">{{ manager.installation.path }}</dd>
        </dl>
        <div class="flex flex-wrap gap-2">
          <Button
            size="sm"
            type="button"
            variant="outline"
            :disabled="manager.loading"
            @click="manager.load()"
          >
            <RefreshCwIcon data-icon="inline-start" />
            重新检测
          </Button>
          <Button size="sm" type="button" variant="outline" @click="manager.openFolder('data')"
            >打开配置目录</Button
          >
          <Button size="sm" type="button" variant="outline" @click="manager.openFolder('logs')"
            >打开日志</Button
          >
          <Button size="sm" type="button" variant="ghost" @click="invoke('exit_manager')"
            >退出管理器</Button
          >
        </div>
      </div>
    </section>
  </form>
</template>
