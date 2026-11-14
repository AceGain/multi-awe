<script setup lang="ts">
import { ContextMenuContent, ContextMenuPortal, ContextMenuRoot, ContextMenuTrigger } from 'reka-ui'
</script>

<template>
  <ContextMenuRoot :modal="false">
    <ContextMenuTrigger as-child>
      <slot />
    </ContextMenuTrigger>
    <ContextMenuPortal>
      <ContextMenuContent
        :collision-padding="8"
        class="bg-popover text-popover-foreground z-50 min-w-44 rounded-[10px] border p-1 shadow-lg
          [&_[role=menuitem]]:flex [&_[role=menuitem]]:min-h-8 [&_[role=menuitem]]:items-center
          [&_[role=menuitem]]:gap-2 [&_[role=menuitem]]:rounded-md [&_[role=menuitem]]:px-2
          [&_[role=menuitem]]:text-sm [&_[role=menuitem]]:outline-none
          [&_[data-highlighted]]:bg-accent [&_[data-highlighted]]:text-accent-foreground
          [&_[data-disabled]]:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0"
      >
        <slot name="actions" />
      </ContextMenuContent>
    </ContextMenuPortal>
  </ContextMenuRoot>
</template>
