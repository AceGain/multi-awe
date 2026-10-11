import { useLayoutEffect } from 'react'
import { CommandPaletteInput, useCommandPaletteContext, type CommandPaletteInputProps } from '@astryxdesign/core/CommandPalette'

export default function CommandSearchInput(props: CommandPaletteInputProps) {
  const palette = useCommandPaletteContext()
  const first = palette?.selectableItems[0]?.value
  const highlight = palette?.setHighlightedIndex
  const query = palette?.search
  // Results become selectable before the search transition finishes.
  useLayoutEffect(() => {
    if (first) highlight?.(0)
  }, [first, query, highlight])
  return <CommandPaletteInput {...props} />
}
