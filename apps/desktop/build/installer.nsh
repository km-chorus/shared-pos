; Chorvex POS installer pages (included by electron-builder, see electron-builder.config.cjs).
; The owner sees: a Welcome page with the Chorvex POS logo, the progress, and a Finish page with the logo.
; Nothing to choose.

; Always install for the current Windows user (no administrator rights), and so skip the "all users or just me" page.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; A Welcome page, which shows the Chorvex POS side picture (installerSidebar).
!macro customWelcomePage
  !insertmacro MUI_PAGE_WELCOME
!macroend

; The app needs 64-bit Windows 10 or 11 (its Electron version does not run on Windows 7, 8 or 8.1, nor on 32-bit
; Windows). Say so plainly before installing anything, rather than install an app that cannot start.
!include "WinVer.nsh"
!include "x64.nsh"
!macro customInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "${PRODUCT_NAME} needs 64-bit Windows 10 or Windows 11.$\r$\n$\r$\nThis computer runs a 32-bit Windows, so ${PRODUCT_NAME} cannot be installed on it. Nothing has been changed." /SD IDOK
    Quit
  ${EndIf}
  ${IfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "${PRODUCT_NAME} needs Windows 10 or Windows 11.$\r$\n$\r$\nThis computer runs an older Windows, so ${PRODUCT_NAME} cannot be installed on it. Nothing has been changed." /SD IDOK
    Quit
  ${EndIf}
!macroend
