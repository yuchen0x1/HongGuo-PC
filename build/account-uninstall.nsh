!ifndef HONGGUO_ACCOUNT_UNINSTALL_INCLUDED
!define HONGGUO_ACCOUNT_UNINSTALL_INCLUDED

# This custom include is emitted in electron-builder's shared script header,
# which is concatenated BEFORE installer.nsi runs its own
# `!include "allowOnlyOneInstallerInstance.nsh"`. Because we define
# customCheckAppRunning here first, that header's `!ifmacrondef
# customCheckAppRunning` guard sees it already defined and SKIPS its own
# `!include "getProcessInfo.nsh"` + `Var pid` for BOTH the installer and the
# uninstaller passes. We must therefore provide them ourselves (getProcessInfo
# has its own include guard, so this is safe even if included again).
!include "getProcessInfo.nsh"
Var pid

!macro customCheckAppRunning
  # $CmdPath / $PowerShellPath / $IsPowerShellAvailable / $pid are already
  # declared by electron-builder's allowOnlyOneInstallerInstance.nsh header and
  # CHECK_APP_RUNNING macro, so do NOT re-declare them here.
  Var /GLOBAL hgUpdatePid
  System::Call 'kernel32::GetCurrentProcessId() i .r0'
  StrCpy $hgUpdatePid $0
  StrCpy $CmdPath "$SYSDIR\cmd.exe"
  StrCpy $PowerShellPath "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  !insertmacro IS_POWERSHELL_AVAILABLE
  ${GetProcessInfo} 0 $pid $1 $2 $3 $4
  !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
  ${if} $R0 == 0
    ${if} ${isUpdated}
      # App-confirmed in-app update: the old client may keep an invisible
      # tray/full-screen window alive while NSIS replaces the executable, so
      # force-close the exact installed executable and retry instead of showing
      # the blocking appCannotBeClosed dialog to the user.
      DetailPrint '正在关闭旧版红果短剧以完成应用内更新...'
      customUpdateKill:
        nsExec::Exec `"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXECUTABLE_FILENAME}" /FI "PID ne $hgUpdatePid"`
        Pop $R0
        Sleep 1000
        !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
        ${if} $R0 == 0
          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY customUpdateKill
          Quit
        ${endif}
    ${else}
      # Manual install / uninstall: keep the stock "application is running"
      # prompt instead of silently killing the user's session.
      !insertmacro _CHECK_APP_RUNNING
    ${endif}
  ${endif}
!macroend

!macro customUnInstall
  Var /GLOBAL hgAccountUninstallResult
  # Reinstall and automatic updates must retain the existing account session.
  ${IfNot} ${isUpdated}
    ClearErrors
    # Electron removes only official Cookies and encrypted account files.
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --uninstall-account-data' $hgAccountUninstallResult
    ${If} ${Errors}
      StrCpy $hgAccountUninstallResult "1"
    ${EndIf}
    ${If} $hgAccountUninstallResult != "0"
      MessageBox MB_OK|MB_ICONEXCLAMATION "无法删除本机红果账号登录数据。请关闭红果短剧后重试卸载。" /SD IDOK
      SetErrorLevel 1
      Abort
    ${EndIf}
  ${EndIf}
!macroend

!endif
