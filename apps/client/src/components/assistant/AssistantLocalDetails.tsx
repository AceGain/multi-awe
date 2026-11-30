import { useEffect, useState } from 'react'
import { homeDir, resolve } from '@tauri-apps/api/path'
import { operationPath, type LocalComputerInput } from '@multi-awe/shared/assistant-local'
import { useTranslate, type MessageKey, type Translate } from '@/i18n'

const fields: Record<string, MessageKey | undefined> = {
  pattern: 'localDetails.pattern', replacement: 'localDetails.replacement', old_string: 'localDetails.oldText', new_string: 'localDetails.newText',
  replace_all: 'localDetails.replaceAll', patch: 'localDetails.fullPatch', recursive: 'localDetails.recursive', pid: 'localDetails.pid',
  wait: 'localDetails.wait', tail: 'localDetails.tail', maxDepth: 'localDetails.maxDepth', showHidden: 'localDetails.showHidden',
  dirsOnly: 'localDetails.directoriesOnly', exclude: 'localDetails.excludedPattern', extension: 'localDetails.extension',
  respectGitignore: 'localDetails.gitignore', contextLines: 'localDetails.contextLines', maxCount: 'localDetails.matchesPerFile',
  caseSensitive: 'localDetails.caseSensitive', includeHidden: 'localDetails.includeHidden', transform: 'localDetails.codeTransform',
  targetName: 'localDetails.targetName', newName: 'localDetails.renameTo', importSpec: 'localDetails.importDeclaration',
}
function formatArgument(t: Translate, value: unknown) {
  if (typeof value === 'boolean') return value ? t('localDetails.yes') : t('localDetails.no')
  return typeof value === 'string' && value.length ? value : JSON.stringify(value, null, 2)
}

export default function AssistantLocalDetails({ input }: { input: LocalComputerInput }) {
  const t = useTranslate()
  const path = operationPath(input)
  const resolvedPath = input.action === 'agentTool' ? undefined : input.resolvedPath
  const [legacyPath, setLegacyPath] = useState<{ original: string; full: string }>()
  useEffect(() => {
    if (!path || resolvedPath) return
    let active = true
    // Older conversations only stored paths relative to the user's home.
    void homeDir().then(home => resolve(home, path)).then(full => {
      if (active && full !== path) setLegacyPath({ original: path, full })
    }).catch(() => {})
    return () => { active = false }
  }, [path, resolvedPath])
  const full = resolvedPath ?? (legacyPath?.original === path ? legacyPath?.full : undefined)
  const args = input.action === 'agentTool' ? Object.entries(input.args) :
    input.action === 'workspaceTool' ? Object.entries(input.args).filter(([key]) => key !== 'path') : []
  const binary = input.action === 'writeFile' && input.encoding === 'base64'
  const pre = 'max-h-80 overflow-auto rounded-md border p-2 text-xs whitespace-pre-wrap break-all'
  const separator = t('common.listSeparator')
  return <dl className="flex min-w-0 flex-col gap-3 text-sm [&_dt]:text-muted-foreground">
    {input.action === 'runCommand' && <div><dt>{t('localDetails.commandShell')}</dt><dd>{input.shell === 'cmd' ? 'CMD' : 'PowerShell'}</dd></div>}
    {path && <div>
      <dt>{input.action === 'runCommand' ? t('localDetails.workingDirectory') : input.action === 'workspaceTool' && input.tool === 'apply_patch' ? t('localDetails.patchRoot') : t('localDetails.path')}</dt>
      <dd className="break-all whitespace-pre-wrap font-mono">{path}</dd>
      {full ? <dd className="break-all whitespace-pre-wrap font-mono">{full}</dd> :
        !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path) && <dd className="text-muted-foreground">{t('localDetails.relativePathHelp')}</dd>}
    </div>}
    {input.action === 'readFile' && input.encoding && <div><dt>{t('localDetails.readFormat')}</dt><dd>{input.encoding}</dd></div>}
    {input.action === 'readFile' && (input.offset != null || input.limit != null || input.showLineNumbers != null) &&
      <div><dt>{t('localDetails.readRange')}</dt><dd>{[
        t('localDetails.fromLine', { line: input.offset ?? 1 }),
        input.limit != null && t('localDetails.lineLimit', { count: input.limit }),
        input.showLineNumbers && t('localDetails.lineNumbers'),
      ].filter(Boolean).join(separator)}</dd></div>}
    {input.action === 'runCommand' && (input.timeout != null || input.tail != null || input.background) &&
      <div><dt>{t('localDetails.commandOptions')}</dt><dd>{[
        t(input.background ? 'localDetails.background' : 'localDetails.foreground'),
        (input.timeout != null || !input.background) && t('localDetails.commandTimeout', { seconds: input.timeout ?? 30 }),
        input.tail != null && t('localDetails.commandTail', { count: input.tail }),
      ].filter(Boolean).join(separator)}</dd></div>}
    {args.map(([key, value]) => {
      const label = Object.hasOwn(fields, key) ? fields[key] : undefined
      return <div key={key}><dt>{label ? t(label) : key}</dt><dd><pre className={pre}>{formatArgument(t, value)}</pre></dd></div>
    })}
    {(input.action === 'writeFile' || input.action === 'runCommand') && <div>
      <dt>{input.action === 'runCommand' ? t('localDetails.fullCommand') : binary ? t('localDetails.base64Content') : t('localDetails.content')}</dt>
      {input.action === 'writeFile' && !input.content.length ? <dd>{t('localDetails.emptyContent')}</dd> : <dd>
        <pre className={pre}>{input.action === 'writeFile' ? input.content : input.command}</pre>
        {input.action === 'writeFile' && !binary && !input.content.trim() &&
          <p className="text-muted-foreground">{t('localDetails.whitespaceContent')} <code>{JSON.stringify(input.content)}</code></p>}
      </dd>}
    </div>}
  </dl>
}
