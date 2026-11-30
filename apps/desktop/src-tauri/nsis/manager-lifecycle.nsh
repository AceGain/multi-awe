!define MULTIAWE_STOP_SCRIPT "${__FILEDIR__}\..\scripts\stop-installed-manager.ps1"

Var MultiAweTarget
Var MultiAwePowerShell
Var MultiAweStopResult
Var MultiAweStopDetail
Var MultiAweShowStatus

; An executable mapped by Windows cannot be opened for writing. OPEN_EXISTING
; never creates a missing file and we close the handle without writing to it.
!macro MultiAweCheckImage RELATIVE_PATH
  System::Call 'kernel32::CreateFileW(w "$MultiAweTarget\${RELATIVE_PATH}", i 0x40000000, i 7, p 0, i 3, i 0, p 0) p.r0 ?e'
  Pop $MultiAweStopDetail
  ${If} $0 P<> -1
    System::Call 'kernel32::CloseHandle(p r0)'
  ${ElseIf} $MultiAweStopDetail != 2 ; ERROR_FILE_NOT_FOUND
  ${AndIf} $MultiAweStopDetail != 3  ; ERROR_PATH_NOT_FOUND
    Goto check_processes
  ${EndIf}
!macroend

; When a legacy uninstall is selected, the hook runs in a page callback.
; Banner owns a UI thread and paints the status while PowerShell is busy.
; Use both Modern UI labels to keep each line within the fixed banner width.
!macro MultiAweRunStopScript LINE1 LINE2 TIMEOUT FLAGS
  ${If} $MultiAweShowStatus == 1
    Banner::show /NOUNLOAD /set 76 "${LINE1}" /set 1030 "${LINE2}" "MultiAWE"
  ${EndIf}
  nsExec::ExecToStack /TIMEOUT=${TIMEOUT} '"$MultiAwePowerShell" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\stop-installed-manager.ps1" -InstallDir "$MultiAweTarget\." ${FLAGS}'
  Pop $MultiAweStopResult
  Pop $MultiAweStopDetail
  ${If} $MultiAweShowStatus == 1
    Banner::destroy
  ${EndIf}
!macroend

; Generate separate entry points because NSIS compiles the uninstaller separately.
!macro MultiAweStopFunction PREFIX
Function ${PREFIX}MultiAweReleaseDirectory
  StrCmp $MultiAweTarget "" done
  Push $0
  !insertmacro MultiAweCheckImage "multi-awe.exe"
  !insertmacro MultiAweCheckImage "multi-gpt.exe"
  !insertmacro MultiAweCheckImage "assistant-runtime\node.exe"
  Pop $0
  Goto done

  check_processes:
  Pop $0
  InitPluginsDir
  File "/oname=$PLUGINSDIR\stop-installed-manager.ps1" "${MULTIAWE_STOP_SCRIPT}"
  StrCpy $MultiAwePowerShell "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  IfFileExists "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" 0 probe
  StrCpy $MultiAwePowerShell "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  probe:
    !insertmacro MultiAweRunStopScript "正在检查哪些进程" "占用此安装目录…" 15000 "-CheckOnly"
    StrCmp $MultiAweStopResult "0" done
    StrCmp $MultiAweStopResult "10" 0 failed
    IfSilent close
    ${GetOptions} $CMDLINE "/P" $MultiAweStopResult
    IfErrors 0 close
    MessageBox MB_OKCANCEL|MB_ICONQUESTION "MultiAWE 正在运行。点击“确定”关闭此安装目录的管理器和后台助手，然后继续。已启动的 ChatGPT、Antigravity 和 Claude 实例会保持运行。" IDOK close IDCANCEL cancel
  close:
    !insertmacro MultiAweRunStopScript "正在关闭此安装目录的" "管理器和后台助手…" 30000 ""
    StrCmp $MultiAweStopResult "0" done
  failed:
    DetailPrint "MultiAWE process check failed ($MultiAweStopResult): $MultiAweTarget $MultiAweStopDetail"
    IfSilent fail
    ${GetOptions} $CMDLINE "/P" $MultiAweStopResult
    IfErrors 0 fail
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "无法确认 MultiAWE 已退出。请在托盘中选择“退出管理器”。如果管理器以管理员身份运行，请先退出该管理器，再点“重试”。$\r$\n$\r$\n$MultiAweStopDetail" IDRETRY probe IDCANCEL cancel
  fail:
    SetErrorLevel 2
    Quit
  cancel:
    SetErrorLevel 1
    Quit
  done:
    ClearErrors
FunctionEnd
!macroend

!insertmacro MultiAweStopFunction ""
!insertmacro MultiAweStopFunction "un."

!macro NSIS_HOOK_PREVIOUSUNINSTALL
  ; /D can change the new target. The old uninstaller uses its registered one.
  ReadRegStr $MultiAweTarget SHCTX "${MANUPRODUCTKEY}" ""
  ${If} $PassiveMode != 1
    StrCpy $MultiAweShowStatus 1
  ${EndIf}
  Call MultiAweReleaseDirectory
  StrCpy $MultiAweShowStatus 0
!macroend

!macro NSIS_HOOK_PREINSTALL
  StrCpy $MultiAweTarget "$INSTDIR"
  Call MultiAweReleaseDirectory
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  StrCpy $MultiAweTarget "$INSTDIR"
  Call un.MultiAweReleaseDirectory
!macroend
