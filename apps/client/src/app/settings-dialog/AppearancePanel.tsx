import { useId } from 'react'
import { ComputerDesktopIcon, MoonIcon, PaintBrushIcon, SunIcon } from '@heroicons/react/24/outline'
import { AspectRatio } from '@astryxdesign/core/AspectRatio'
import { Card } from '@astryxdesign/core/Card'
import { Grid } from '@astryxdesign/core/Grid'
import { HStack } from '@astryxdesign/core/HStack'
import { SelectableCardInputContext } from '@astryxdesign/core/internal/selectable-card'
import { SelectableCard } from '@astryxdesign/core/SelectableCard'
import { StackItem } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { Theme } from '@astryxdesign/core/theme'
import { VStack } from '@astryxdesign/core/VStack'
import { neutralTheme } from '@astryxdesign/theme-neutral/built'
import type { Theme as ThemePreference } from '@multi-awe/shared'
import { desktop } from '@/services/native'
import { useManagerStore } from '@/stores/manager'
import { usePreferencesStore } from '@/stores/preferences'

const themes = [
  { value: 'light', label: '浅色', icon: SunIcon },
  { value: 'dark', label: '深色', icon: MoonIcon },
  { value: 'auto', label: '跟随系统', icon: ComputerDesktopIcon },
] as const

const previewBar = 'h-1 w-1/2 rounded-full bg-(--color-border-emphasized)'

function ThemePreviewCanvas({ mode }: { mode: 'light' | 'dark' }) {
  return (
    <Theme theme={neutralTheme} mode={mode}>
      <VStack height="100%" padding={2} gap={1.5} className="bg-(--color-background-muted)">
        <VStack gap={1} align="center">
          <span className="h-1 w-2/3 rounded-full bg-(--color-border-emphasized)" />
          <span className={previewBar} />
        </VStack>
        <StackItem size="fill">
          <VStack height="100%" padding={2} gap={1} justify="center" className="bg-(--color-background-surface)">
            {[0, 1, 2].map(row => <span key={row} className={previewBar} />)}
          </VStack>
        </StackItem>
      </VStack>
    </Theme>
  )
}

function ThemePreview({ value }: { value: ThemePreference }) {
  return (
    <AspectRatio ratio={3 / 2} className="pointer-events-none">
      <VStack height="100%" aria-hidden="true" className="overflow-hidden rounded-(--radius-element)">
        {value === 'auto' ? (
          <HStack gap={0} height="100%">
            <StackItem size="fill"><ThemePreviewCanvas mode="light" /></StackItem>
            <StackItem size="fill"><ThemePreviewCanvas mode="dark" /></StackItem>
          </HStack>
        ) : <ThemePreviewCanvas mode={value} />}
      </VStack>
    </AspectRatio>
  )
}

export default function AppearancePanel() {
  const manager = useManagerStore()
  const preferences = usePreferencesStore()
  const labelId = useId()
  const disabled = !!manager.busy.settings || (desktop && manager.loading && !manager.config)

  function updateTheme(value: ThemePreference) {
    if (disabled || value === preferences.theme) return
    if (manager.config) void manager.saveSettings({ ...manager.config.settings, theme: value })
    else preferences.setTheme(value)
  }

  return (
    <Card variant="muted" padding={4}>
      <VStack gap={3}>
        <HStack gap={2} align="center">
          <PaintBrushIcon aria-hidden="true" width={18} height={18} />
          <Text id={labelId} type="body" weight="semibold">界面主题</Text>
        </HStack>
        <Grid role="radiogroup" aria-labelledby={labelId} columns={{ minWidth: 96, max: 3 }} gap={2} maxWidth={480}>
          {/* The pinned Core version uses this context to give its preview cards native radio inputs. */}
          {themes.map(({ value, label, icon: Icon }) => (
            <SelectableCardInputContext key={value} value={{ type: 'radio', name: labelId, value }}>
              <SelectableCard label={label} padding={2} isSelected={preferences.theme === value}
                isDisabled={disabled} onChange={() => updateTheme(value)}>
                <VStack gap={1.5}>
                  <ThemePreview value={value} />
                  <HStack gap={1} align="center" justify="center">
                    <Icon aria-hidden="true" width={16} height={16} />
                    <Text type="supporting" weight={preferences.theme === value ? 'semibold' : undefined}>{label}</Text>
                  </HStack>
                </VStack>
              </SelectableCard>
            </SelectableCardInputContext>
          ))}
        </Grid>
      </VStack>
    </Card>
  )
}
