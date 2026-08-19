<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import {
  BoxesIcon, ChevronRightIcon, CrosshairIcon, FolderOpenIcon, InfoIcon, SparklesIcon,
  PencilIcon, PlayIcon, PlusIcon, SearchIcon, SettingsIcon,
} from '@lucide/vue'
import { ContextMenuGroup, ContextMenuItem, ContextMenuSeparator } from 'reka-ui'
import InstanceStatus from '@/components/InstanceStatus.vue'
import SidebarContextMenu from '@/components/SidebarContextMenu.vue'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarRail,
  useSidebar,
} from '@/components/ui/sidebar'
import ProfileIcon from '@/components/ProfileIcon.vue'
import ProfileEditor from '@/components/ProfileEditor.vue'
import { desktop } from '@/services/native'
import { useManagerStore } from '@/stores/manager'
import { useSettingsDialogStore } from '@/stores/settings-dialog'

const route = useRoute()
const router = useRouter()
const manager = useManagerStore()
const settings = useSettingsDialogStore()
const { isMobile, state, setOpenMobile } = useSidebar()
const commandOpen = ref(false)
const createOpen = ref(false)
const editingId = ref<string>()
const editingProfile = computed(() => manager.profiles.find((profile) => profile.id === editingId.value))
const groupOpen = ref(true)
const isIconSidebar = computed(() => !isMobile.value && state.value === 'collapsed')
const navigation = [
  { to: '/assistant', label: '助手', icon: SparklesIcon },
  { to: '/instances', label: '实例', icon: BoxesIcon },
]
function navigate() {
  setOpenMobile(false)
}
function openCommand() {
  setOpenMobile(false)
  commandOpen.value = true
}
function openCreate() {
  setOpenMobile(false)
  createOpen.value = true
}
function openSettings() {
  commandOpen.value = false
  navigate()
  settings.show()
}
function openDetails(id: string) {
  navigate()
  void router.push(`/instances/${id}`)
}
function canStart(id: string) {
  const state = manager.runtime(id)?.state
  return state === 'stopped' || state === 'error'
}
function closeEditor() {
  createOpen.value = false
  editingId.value = undefined
}
function selectCommand(to: string) {
  commandOpen.value = false
  navigate()
  void router.push(to)
}
function commandShortcut(event: KeyboardEvent) {
  if (!settings.open && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    if (commandOpen.value) commandOpen.value = false
    else openCommand()
  }
}
onMounted(() => window.addEventListener('keydown', commandShortcut))
onUnmounted(() => window.removeEventListener('keydown', commandShortcut))
</script>

<template>
  <Sidebar collapsible="icon" aria-label="工作空间导航">
    <div class="shrink-0 px-2 pt-2">
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            variant="outline"
            tooltip="搜索实例或命令（Ctrl+K）"
            aria-label="搜索实例或命令"
            aria-haspopup="dialog"
            :aria-expanded="commandOpen"
            @click="openCommand"
          >
            <SearchIcon />
            <span>搜索实例或命令…</span>
            <kbd class="ml-auto text-xs text-muted-foreground group-data-[collapsible=icon]:hidden"
              >Ctrl K</kbd
            >
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </div>
    <div class="shrink-0 p-2">
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            tooltip="新增实例"
            aria-label="新增实例"
            aria-haspopup="dialog"
            :aria-expanded="createOpen"
            :disabled="!desktop || !manager.config"
            @click="openCreate"
          >
            <PlusIcon /><span>新增实例</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <SidebarMenuButton as-child :is-active="route.name === 'assistant'" tooltip="助手">
            <RouterLink to="/assistant" @click="navigate">
              <SparklesIcon /><span>助手</span>
            </RouterLink>
          </SidebarMenuButton>
        </SidebarMenuItem>
        <SidebarMenuItem>
          <SidebarMenuButton as-child :is-active="route.name === 'instances'" tooltip="实例">
            <RouterLink to="/instances" @click="navigate">
              <BoxesIcon /><span>实例</span>
            </RouterLink>
          </SidebarMenuButton>
          <SidebarMenuBadge>{{ manager.profiles.length }}</SidebarMenuBadge>
        </SidebarMenuItem>
      </SidebarMenu>
    </div>
    <SidebarContent class="gap-0 group-data-[collapsible=icon]:overflow-y-auto">
      <SidebarGroup v-if="manager.loading && !manager.config">
        <SidebarGroupContent>
          <SidebarMenu>
            <SidebarMenuItem v-for="item in 2" :key="item"
              ><SidebarMenuSkeleton show-icon
            /></SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>
      <Collapsible
        v-if="manager.profiles.length"
        class="group/collapsible shrink-0"
        :open="isIconSidebar || groupOpen"
        :disabled="isIconSidebar"
        @update:open="groupOpen = $event"
      >
        <SidebarGroup>
          <SidebarGroupLabel
            as-child
            class="text-sm text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
          >
            <CollapsibleTrigger class="w-full" :tabindex="isIconSidebar ? -1 : 0">
              <span>ChatGPT</span>
              <ChevronRightIcon
                class="ml-auto transition-transform group-data-[state=open]/collapsible:rotate-90"
              />
            </CollapsibleTrigger>
          </SidebarGroupLabel>
          <CollapsibleContent>
            <SidebarGroupContent>
              <SidebarMenu aria-label="ChatGPT">
                <SidebarContextMenu v-for="profile in manager.profiles" :key="profile.id">
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      as-child
                      :is-active="route.params.id === profile.id"
                      :tooltip="profile.name"
                    >
                      <RouterLink :to="`/instances/${profile.id}`" @click="navigate">
                        <ProfileIcon
                          size="sm"
                          :color="profile.source === 'default' ? undefined : profile.color"
                        />
                        <span class="pr-12">{{ profile.name }}</span>
                      </RouterLink>
                    </SidebarMenuButton>
                    <SidebarMenuBadge><InstanceStatus :profile-id="profile.id" /></SidebarMenuBadge>
                  </SidebarMenuItem>
                  <template #actions>
                    <ContextMenuGroup>
                      <ContextMenuItem
                        v-if="manager.canFocus(profile.id)"
                        :disabled="manager.busy[profile.id] || !!manager.monitorError"
                        @select="manager.action(profile.id, 'focus')"
                      >
                        <CrosshairIcon /> 定位窗口
                      </ContextMenuItem>
                      <ContextMenuItem
                        v-else
                        :disabled="!canStart(profile.id) || manager.busy[profile.id] || !!manager.monitorError"
                        @select="manager.action(profile.id, 'start')"
                      >
                        <PlayIcon /> 启动实例
                      </ContextMenuItem>
                      <ContextMenuItem @select="openDetails(profile.id)">
                        <InfoIcon /> 查看详情
                      </ContextMenuItem>
                    </ContextMenuGroup>
                    <ContextMenuSeparator class="bg-border mx-1 my-1 h-px" />
                    <ContextMenuGroup>
                      <ContextMenuItem
                        :disabled="manager.busy[profile.id] || manager.busy.saveProfile"
                        @select="editingId = profile.id"
                      >
                        <PencilIcon /> 编辑配置
                      </ContextMenuItem>
                      <ContextMenuItem
                        :disabled="manager.busy.folder"
                        @select="manager.openFolder('profile', profile.id)"
                      >
                        <FolderOpenIcon /> 打开资料目录
                      </ContextMenuItem>
                    </ContextMenuGroup>
                  </template>
                </SidebarContextMenu>
              </SidebarMenu>
            </SidebarGroupContent>
          </CollapsibleContent>
        </SidebarGroup>
      </Collapsible>
    </SidebarContent>
    <SidebarFooter>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            type="button"
            tooltip="设置"
            aria-haspopup="dialog"
            :aria-expanded="settings.open"
            :is-active="settings.open"
            @click="openSettings"
          >
            <SettingsIcon /><span>设置</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    </SidebarFooter>
    <SidebarRail aria-label="展开或折叠侧栏" title="展开或折叠侧栏" />
  </Sidebar>
  <CommandDialog
    v-model:open="commandOpen"
    title="搜索实例或命令"
    description="搜索实例名称、备注或页面，使用方向键选择并按 Enter 打开。"
  >
    <CommandInput placeholder="搜索实例或命令…" aria-label="搜索实例或命令" />
    <CommandList>
      <CommandEmpty>没有匹配的实例或命令</CommandEmpty>
      <CommandGroup heading="导航">
        <CommandItem
          v-for="item in navigation"
          :key="item.to"
          :value="item.to"
          @select="selectCommand(item.to)"
        >
          <component :is="item.icon" /><span>{{ item.label }}</span>
        </CommandItem>
        <CommandItem value="/settings" @select="openSettings">
          <SettingsIcon /><span>设置</span>
        </CommandItem>
      </CommandGroup>
      <CommandGroup v-if="manager.profiles.length" heading="ChatGPT">
        <CommandItem
          v-for="profile in manager.profiles"
          :key="profile.id"
          :value="profile.id"
          @select="selectCommand(`/instances/${profile.id}`)"
        >
          <ProfileIcon size="sm" :color="profile.source === 'default' ? undefined : profile.color" />
          <span class="truncate">{{ profile.name }}</span>
          <span class="sr-only">ChatGPT {{ profile.note }}</span>
        </CommandItem>
      </CommandGroup>
    </CommandList>
  </CommandDialog>
  <ProfileEditor
    v-if="createOpen || editingProfile"
    :key="editingProfile?.id ?? 'new'"
    :profile="editingProfile"
    @close="closeEditor"
    @imported="id => router.push(`/instances/${id}`)"
  />
</template>
