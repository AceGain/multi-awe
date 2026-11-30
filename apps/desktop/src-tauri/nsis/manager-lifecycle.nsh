; The default upgrade page runs the *installed* uninstaller before Section Install.
; Prepare its registered directory while leaving Welcome. Passive installs skip
; Welcome, and silent installs go directly to the install section.
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE MultiAwePreparePrevious
!define MUI_CUSTOMFUNCTION_GUIINIT MultiAwePreparePassive
!define MULTIAWE_STOP_SCRIPT "${__FILEDIR__}\..\scripts\stop-installed-manager.ps1"

Var MultiAweTarget
Var MultiAwePowerShell
Var MultiAweStopResult
Var MultiAweStopDetail

; Generate separate entry points because NSIS compiles the uninstaller separately.
!macro MultiAweStopFunction PREFIX
Function ${PREFIX}MultiAweReleaseDirectory
  StrCmp $MultiAweTarget "" done
  IfFileExists "$MultiAweTarget\*.*" 0 done
  InitPluginsDir
  File "/oname=$PLUGINSDIR\stop-installed-manager.ps1" "${MULTIAWE_STOP_SCRIPT}"
  StrCpy $MultiAwePowerShell "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  IfFileExists "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" 0 probe
  StrCpy $MultiAwePowerShell "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  probe:
    nsExec::ExecToStack '"$MultiAwePowerShell" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\stop-installed-manager.ps1" -InstallDir "$MultiAweTarget\." -CheckOnly'
    Pop $MultiAweStopResult
    Pop $MultiAweStopDetail
    StrCmp $MultiAweStopResult "0" done
    StrCmp $MultiAweStopResult "10" 0 failed
    IfSilent close
    ${GetOptions} $CMDLINE "/P" $MultiAweStopResult
    IfErrors 0 close
    MessageBox MB_OKCANCEL|MB_ICONQUESTION "MultiAWE 正在运行。点击“确定”关闭此安装目录的管理器和后台助手，然后继续。已启动的 ChatGPT、Antigravity 和 Claude 实例会保持运行。" IDOK close IDCANCEL cancel
  close:
    nsExec::ExecToStack '"$MultiAwePowerShell" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\stop-installed-manager.ps1" -InstallDir "$MultiAweTarget\."'
    Pop $MultiAweStopResult
    Pop $MultiAweStopDetail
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

Function MultiAwePreparePrevious
  ; A user can supply /D for the new target. The legacy uninstaller still
  ; operates on its registered directory, as does Tauri's PageLeaveReinstall.
  ReadRegStr $MultiAweTarget HKCU "Software\acegain\MultiAWE" ""
  Call MultiAweReleaseDirectory
FunctionEnd

Function MultiAwePreparePassive
  ${GetOptions} $CMDLINE "/P" $MultiAweStopResult
  IfErrors +2
  Call MultiAwePreparePrevious
  ClearErrors
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  StrCpy $MultiAweTarget "$INSTDIR"
  Call MultiAweReleaseDirectory
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  StrCpy $MultiAweTarget "$INSTDIR"
  Call un.MultiAweReleaseDirectory
!macroend
