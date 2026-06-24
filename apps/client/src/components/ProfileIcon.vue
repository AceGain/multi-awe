<script setup lang="ts">
import mark from '@/assets/chatgpt-mark.png'
import { SquareIcon } from '@lucide/vue'
import { cn } from '@/lib/utils'
defineProps<{ app?: 'chatgpt' | 'opencode'; color?: string; size?: 'default' | 'sm' }>()
</script>

<template>
  <SquareIcon v-if="app === 'opencode'" :class="cn('shrink-0', size === 'sm' ? 'size-4' : 'size-7')" :style="{ color }" aria-hidden="true" />
  <span v-else
    :class="cn('inline-block shrink-0 bg-current', size === 'sm' ? 'size-4' : 'size-7')"
    :style="{
      color: color || 'currentColor',
      maskImage: `url(${mark})`,
      maskSize: 'contain',
      maskRepeat: 'no-repeat',
      maskPosition: 'center',
    }"
    aria-hidden="true"
  />
</template>
