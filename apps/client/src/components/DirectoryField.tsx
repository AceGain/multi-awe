import { Button } from '@astryxdesign/core/Button'
import { TextInput, type TextInputProps } from '@astryxdesign/core/TextInput'
import { FolderOpen } from 'lucide-react'

type Props = Pick<TextInputProps, 'id' | 'label' | 'description' | 'placeholder' | 'value' | 'onChange' | 'status' | 'isDisabled'> & {
  browseLabel: string
  onBrowse: () => void
}

export default function DirectoryField({ browseLabel, onBrowse, ...input }: Props) {
  return <div className="flex items-end gap-2">
    <TextInput {...input} width="100%" />
    <Button isIconOnly label={browseLabel} icon={<FolderOpen size={16} />} isDisabled={input.isDisabled} onClick={onBrowse} />
  </div>
}
