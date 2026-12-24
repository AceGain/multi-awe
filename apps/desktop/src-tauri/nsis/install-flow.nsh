Var InstallKind
Var ExistingVersion
Var MsiProduct
Var MsiInstallLocation
Var InstallMutex
Var InstallPathInput
Var InstallDesktop
Var DesktopShortcut
Var StagePrepared
Var InstallerFailure
Var InstallerPowerShell
Var InstallerResult
Var TimingFile
Var TimingStart
Var TimingLast
Var TimingStage

; Per-run, local-only timings. Do not log paths, command lines or error text.
; A logging failure must never change installer control flow.
!macro MultiAweTime STAGE
  StrCpy $TimingStage "${STAGE}"
  Call MultiAweRecordTime
!macroend

Function MultiAweRecordTime
  Push $0
  Push $1
  Push $2
  Push $3
  StrCpy $3 0
  IfErrors 0 +2
  StrCpy $3 1
  System::Call 'kernel32::GetTickCount() i.r0'
  IntOp $1 $0 - $TimingLast
  IntOp $2 $0 - $TimingStart
  StrCpy $TimingLast $0
  ClearErrors
  FileOpen $0 "$TimingFile" a
  IfErrors +4
  FileSeek $0 0 END
  FileWrite $0 "$TimingStage $1 $2$\r$\n"
  FileClose $0
  ClearErrors
  StrCmp $3 0 +2
  SetErrors
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

!macro MultiAweLanguage
  System::Call 'kernel32::GetUserDefaultUILanguage() i.r0'
  ${Switch} $0
    ${Case} 1028
    ${Case} 3076
    ${Case} 5124
      StrCpy $LANGUAGE ${LANG_TRADCHINESE}
      ${Break}
    ${Case} 2052
    ${Case} 4100
      StrCpy $LANGUAGE ${LANG_SIMPCHINESE}
      ${Break}
    ${Default}
      StrCpy $LANGUAGE ${LANG_ENGLISH}
  ${EndSwitch}
!macroend

!macro MultiAweAcquireInstallMutex
  ; The install and uninstall records are shared by all paths for this product.
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Global\${BUNDLEID}.installer") p.s ?e'
  Pop $0
  Pop $InstallMutex
  ${If} $InstallMutex P= 0
  ${OrIf} $0 = 183
    MessageBox MB_ICONEXCLAMATION "$(maBusy)" /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

Function FindWixInstall
  StrCpy $MsiProduct ""
  StrCpy $MsiInstallLocation ""
  StrCpy $0 0
  msi_loop:
    EnumRegKey $1 HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall" $0
    StrCmp $1 "" msi_done
    IntOp $0 $0 + 1
    StrCpy $2 "Software\Microsoft\Windows\CurrentVersion\Uninstall\$1"
    ReadRegDWORD $3 HKLM "$2" "WindowsInstaller"
    StrCmp $3 "1" 0 msi_loop
    ReadRegStr $3 HKLM "$2" "DisplayName"
    StrCmp $3 "${PRODUCTNAME}" 0 msi_loop
    ReadRegStr $3 HKLM "$2" "Publisher"
    StrCmp $3 "${MANUFACTURER}" 0 msi_loop
    System::Call 'msi::MsiQueryProductStateW(w r1) i.r3'
    IntCmp $3 5 0 msi_loop msi_loop ; INSTALLSTATE_DEFAULT
    StrCpy $MsiProduct $1
    ReadRegStr $ExistingVersion HKLM "$2" "DisplayVersion"
    ReadRegStr $MsiInstallLocation HKLM "$2" "InstallLocation"
  msi_done:
FunctionEnd

Function MultiAweDetectInstall
  StrCpy $InstallKind "install"
  ReadRegStr $ExistingVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
  ReadRegStr $0 SHCTX "${UNINSTKEY}" "UninstallString"
  ${If} $0 != ""
    ; Upgrade the registered installation even if /D was supplied.
    Call RestorePreviousInstallLocation
    ${If} $4 == ""
    ${AndIf} $UpdateMode = 1
      MessageBox MB_ICONEXCLAMATION "$(maUpdateMissing)" /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
    StrCpy $InstallKind "update"
  ${ElseIf} $UpdateMode = 1
    MessageBox MB_ICONEXCLAMATION "$(maUpdateMissing)" /SD IDOK
    SetErrorLevel 2
    Quit
  ${Else}
    Call FindWixInstall
    ${If} $MsiProduct != ""
      StrCpy $WixMode 1
      StrCpy $InstallKind "msi"
      ${If} $PassiveMode = 1
      ${OrIf} ${Silent}
        MessageBox MB_ICONEXCLAMATION "$(maMsiInteractive)" /SD IDOK
        SetErrorLevel 2
        Quit
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ${If} $ExistingVersion != ""
    nsis_tauri_utils::SemverCompare "${VERSION}" $ExistingVersion
    Pop $0
    ${If} $0 = -1
      MessageBox MB_ICONEXCLAMATION "$(maOlderPackage)" /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${EndIf}
FunctionEnd

Function MultiAweInstallPage
  ${IfThen} $PassiveMode = 1 ${|} Abort ${|}
  nsDialogs::Create 1018
  Pop $0
  ${IfThen} $0 == "error" ${|} Abort ${|}
  ${Switch} $InstallKind
    ${Case} "update"
      StrCpy $0 "$(maUpdate)"
      StrCpy $1 "$(maUpdateDetail)"
      ${Break}
    ${Case} "msi"
      StrCpy $0 "$(maMigrate)"
      StrCpy $1 "$(maMigrateDetail)"
      ${Break}
    ${Default}
      StrCpy $0 "$(maInstall)"
      StrCpy $1 "$(maInstallDetail)"
  ${EndSwitch}
  !insertmacro MUI_HEADER_TEXT "MultiAWE ${VERSION}" "$1"
  GetDlgItem $2 $HWNDPARENT 1
  SendMessage $2 ${WM_SETTEXT} 0 "STR:$0"
  ${If} $ExistingVersion != ""
    ${NSD_CreateLabel} 0 1u 100% 13u "$(maInstalledVersion)"
    Pop $0
  ${EndIf}
  StrCpy $InstallPathInput ""
  ${If} $InstallKind == "install"
  ${OrIf} $InstallKind == "msi"
    ${NSD_CreateLabel} 0 16u 100% 12u "$(maInstallDirectory)"
    Pop $0
    ${NSD_CreateDirRequest} 0 30u 75% 13u "$INSTDIR"
    Pop $InstallPathInput
    ${NSD_CreateBrowseButton} 76% 30u 24% 13u "$(maBrowse)"
    Pop $0
    ${NSD_OnClick} $0 MultiAweBrowse
  ${Else}
    ${NSD_CreateLabel} 0 16u 100% 24u "$INSTDIR"
    Pop $0
  ${EndIf}
  ${NSD_CreateCheckbox} 0 53u 100% 13u "$(createDesktop)"
  Pop $InstallDesktop
  ${NSD_SetState} $InstallDesktop $DesktopShortcut
  nsDialogs::Show
FunctionEnd

Function MultiAweBrowse
  Pop $0
  ${NSD_GetText} $InstallPathInput $0
  nsDialogs::SelectFolderDialog "$(maBrowse)" "$0"
  Pop $0
  ${If} $0 != "error"
    ${NSD_SetText} $InstallPathInput "$0"
  ${EndIf}
FunctionEnd

Function ReleasePreviousInstall
  ${If} $InstallKind == "update"
    Call ReleaseInstallDirectory
  ${ElseIf} $InstallKind == "msi"
    StrCpy $MultiAweTarget "$MsiInstallLocation"
    Call MultiAweReleaseDirectory
  ${EndIf}
FunctionEnd

Function MultiAweChooseInstall
  ${If} $InstallPathInput != ""
    ${NSD_GetText} $InstallPathInput $INSTDIR
    ${If} $INSTDIR == ""
      MessageBox MB_ICONEXCLAMATION "$(maChooseDirectory)"
      Abort
    ${EndIf}
  ${EndIf}
  ${NSD_GetState} $InstallDesktop $DesktopShortcut
  StrCpy $MultiAweConsent 1
  ; Close the previous manager before advancing to the installation page.
  !insertmacro MultiAweTime selection
  StrCpy $MultiAweShowStatus 1
  Call ReleasePreviousInstall
  !insertmacro MultiAweTime close
  StrCpy $MultiAweShowStatus 0
FunctionEnd

!define MULTIAWE_INSTALL_FILES "${__FILEDIR__}\..\scripts\install-files.ps1"
!define MULTIAWE_MSI_MIGRATION "${__FILEDIR__}\..\scripts\migrate-msi.ps1"

!macro MultiAweInstallerShell
  InitPluginsDir
  StrCpy $InstallerPowerShell "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  IfFileExists "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" 0 +2
  StrCpy $InstallerPowerShell "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
!macroend

!define MULTIAWE_PATH_SCRIPT "${__FILEDIR__}\..\scripts\cli-path.ps1"
!macro MultiAweCliPath ACTION
  !insertmacro MultiAweInstallerShell
  File "/oname=$PLUGINSDIR\cli-path.ps1" "${MULTIAWE_PATH_SCRIPT}"
  nsExec::ExecToStack /TIMEOUT=15000 '"$InstallerPowerShell" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\cli-path.ps1" -Action ${ACTION} -InstallDir "$INSTDIR\." -Publisher "${MANUFACTURER}" -Product "${PRODUCTNAME}"'
  Pop $0
  Pop $1
  ${If} $0 == 0
    SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=1000
  ${Else}
    DetailPrint "CLI PATH: $1"
  ${EndIf}
!macroend

!macro MultiAweFiles ACTION DETAIL
  !insertmacro MultiAweInstallerShell
  File "/oname=$PLUGINSDIR\installer-identity.ps1" "${MULTIAWE_IDENTITY_SCRIPT}"
  File "/oname=$PLUGINSDIR\install-files.ps1" "${MULTIAWE_INSTALL_FILES}"
  DetailPrint "${DETAIL}"
  !if "${ACTION}" == "Install"
    IfFileExists "$INSTDIR\assistant-runtime\server\node_modules\*.*" 0 +2
    DetailPrint "$(maRetiring)"
  !else if "${ACTION}" == "Complete"
    IfFileExists "$INSTDIR\.multiawe-install\retired-modules\*.*" 0 +2
    DetailPrint "$(maCleaning)"
  !endif
  ; A pre-inventory Node installation can require hashing and backing up over 13,000 files.
  nsExec::ExecToStack /TIMEOUT=600000 '"$InstallerPowerShell" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\install-files.ps1" -Action ${ACTION} -InstallDir "$INSTDIR\." -Publisher "${MANUFACTURER}" -Product "${PRODUCTNAME}" -BundleId "${BUNDLEID}" -TimingFile "$TimingFile" -MsiProduct "$MsiProduct"'
  Pop $InstallerResult
  Pop $InstallerFailure
!macroend

!macro MultiAweRequireFiles
  ${If} $InstallerResult != "0"
    DetailPrint "$InstallerFailure"
    SetErrorLevel 2
    Abort
  ${EndIf}
!macroend

!macro MultiAweMigrateMsi
  ${If} $WixMode = 1
    !insertmacro MultiAweInstallerShell
    File "/oname=$PLUGINSDIR\migrate-msi.ps1" "${MULTIAWE_MSI_MIGRATION}"
    File "/oname=$PLUGINSDIR\stop-installed-manager.ps1" "${MULTIAWE_STOP_SCRIPT}"
    DetailPrint "$(maMigrating)"
    nsExec::ExecToStack /TIMEOUT=300000 '"$InstallerPowerShell" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\migrate-msi.ps1" -ProductCode "$MsiProduct" -InstallDir "$INSTDIR\." -Product "${PRODUCTNAME}" -Publisher "${MANUFACTURER}"'
    Pop $InstallerResult
    Pop $InstallerFailure
    !insertmacro MultiAweRequireFiles
  ${EndIf}
!macroend
