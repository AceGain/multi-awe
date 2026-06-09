<script setup lang="ts">
import mark from '@/assets/chatgpt-mark.png'
import { cn } from '@/lib/utils'
defineProps<{ color?: string; size?: 'default' | 'sm' }>()
</script>

<template>
  <span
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
