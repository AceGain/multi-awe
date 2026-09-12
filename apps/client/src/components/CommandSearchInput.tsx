import { useEffect } from 'react'
import { CommandPaletteInput, useCommandPaletteContext, type CommandPaletteInputProps } from '@astryxdesign/core/CommandPalette'

export default function CommandSearchInput(props: CommandPaletteInputProps) {
  const palette = useCommandPaletteContext()
  const first = palette?.selectableItems[0]?.value
  const highlight = palette?.setHighlightedIndex
  const query = palette?.search
  const busy = palette?.isBusy
  useEffect(() => {
    if (first && !busy) highlight?.(0)
  }, [first, query, highlight, busy])
  return <CommandPaletteInput {...props} />
}
