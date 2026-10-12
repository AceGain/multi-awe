<script setup lang="ts">
import { CircleHelpIcon } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

defineProps<{ label: string; text: string }>()
</script>

<template>
  <Tooltip disable-hoverable-content>
    <TooltipTrigger as-child>
      <Button type="button" variant="ghost" size="icon-xs" :aria-label="`${label}说明`">
        <CircleHelpIcon />
      </Button>
    </TooltipTrigger>
    <TooltipContent :side-offset="6">{{ text }}</TooltipContent>
  </Tooltip>
</template>
