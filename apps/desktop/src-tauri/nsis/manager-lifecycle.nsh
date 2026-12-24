!define MULTIAWE_STOP_SCRIPT "${__FILEDIR__}\..\scripts\stop-installed-manager.ps1"

!define MULTIAWE_IDENTITY_SCRIPT "${__FILEDIR__}\..\scripts\installer-identity.ps1"
Var MultiAweTarget
Var MultiAwePowerShell
Var MultiAweStopResult
Var MultiAweStopDetail
Var MultiAweConsent

!ifdef MULTIAWE_PACKAGE_INSTALLER
  Var MultiAweShowStatus
  !include "${__FILEDIR__}\install-strings.nsh"
  !define MULTIAWE_PROBE "$(maStopProbe)"
  !define MULTIAWE_CLOSE "$(maStopClose)"
  !define MULTIAWE_CONSENT "$(maStopPrompt)"
  !define MULTIAWE_CLOSE_FAILED "$(maStopFailed)"
!else
  !define MULTIAWE_PROBE "Checking the installation directory..."
  !define MULTIAWE_CLOSE "Closing MultiAWE and its background services..."
  !define MULTIAWE_CONSENT "Close MultiAWE to continue?"
  !define MULTIAWE_CLOSE_FAILED "Exit MultiAWE and retry."
!endif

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

!macro MultiAweRunStopScript DETAIL TIMEOUT FLAGS
  DetailPrint "${DETAIL}"
  !ifdef MULTIAWE_PACKAGE_INSTALLER
    ${If} $MultiAweShowStatus = 1
      Banner::show /NOUNLOAD /set 76 "MultiAWE" /set 1030 "$(maWaitForManager)" "MultiAWE"
    ${EndIf}
  !endif
  nsExec::ExecToStack /TIMEOUT=${TIMEOUT} '"$MultiAwePowerShell" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\stop-installed-manager.ps1" -InstallDir "$MultiAweTarget\." ${FLAGS}'
  Pop $MultiAweStopResult
  Pop $MultiAweStopDetail
  !ifdef MULTIAWE_PACKAGE_INSTALLER
    ${If} $MultiAweShowStatus = 1
      Banner::destroy
    ${EndIf}
  !endif
!macroend

; Generate separate entry points because NSIS compiles the uninstaller separately.
!macro MultiAweStopFunction PREFIX
Function ${PREFIX}MultiAweReleaseDirectory
  StrCmp $MultiAweTarget "" done
  Push $0
  !insertmacro MultiAweCheckImage "multi-awe.exe"
  !insertmacro MultiAweCheckImage "multi-gpt.exe"
  !insertmacro MultiAweCheckImage "cli\mawe.exe"
  !insertmacro MultiAweCheckImage "assistant-runtime\assistant.exe"
  !insertmacro MultiAweCheckImage "assistant-runtime\node.exe"
  Pop $0
  Goto done

  check_processes:
  Pop $0
  InitPluginsDir
  File "/oname=$PLUGINSDIR\installer-identity.ps1" "${MULTIAWE_IDENTITY_SCRIPT}"
  File "/oname=$PLUGINSDIR\stop-installed-manager.ps1" "${MULTIAWE_STOP_SCRIPT}"
  StrCpy $MultiAwePowerShell "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  IfFileExists "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" 0 probe
  StrCpy $MultiAwePowerShell "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  probe:
    ; The close script itself verifies ownership and checks for active CLI
    ; operations. Only run a separate probe if consent is still needed.
    StrCmp $MultiAweConsent "1" close
    IfSilent close
    ${GetOptions} $CMDLINE "/P" $MultiAweStopResult
    IfErrors 0 close
    !insertmacro MultiAweRunStopScript "${MULTIAWE_PROBE}" 15000 "-CheckOnly"
    StrCmp $MultiAweStopResult "0" done
    StrCmp $MultiAweStopResult "10" 0 failed
    MessageBox MB_OKCANCEL|MB_ICONQUESTION "${MULTIAWE_CONSENT}" IDOK close IDCANCEL cancel
  close:
    !insertmacro MultiAweRunStopScript "${MULTIAWE_CLOSE}" 30000 ""
    StrCmp $MultiAweStopResult "0" done
  failed:
    DetailPrint "MultiAWE process check failed ($MultiAweStopResult): $MultiAweTarget $MultiAweStopDetail"
    IfSilent fail
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${MULTIAWE_CLOSE_FAILED}$\r$\n$\r$\n$MultiAweStopDetail" IDRETRY probe IDCANCEL cancel
  fail:
    SetErrorLevel 2
    Abort
  cancel:
    !ifdef MULTIAWE_PACKAGE_INSTALLER
      StrCpy $MultiAweShowStatus 0
    !endif
    SetErrorLevel 1
    Abort
  done:
    ClearErrors
FunctionEnd
!macroend

!insertmacro MultiAweStopFunction ""
!insertmacro MultiAweStopFunction "un."

!macro NSIS_HOOK_PREINSTALL
  StrCpy $MultiAweTarget "$INSTDIR"
  Call MultiAweReleaseDirectory
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  StrCpy $MultiAweTarget "$INSTDIR"
  Call un.MultiAweReleaseDirectory
!macroend

!ifdef MULTIAWE_PACKAGE_INSTALLER
  !include "${__FILEDIR__}\install-flow.nsh"
!endif
