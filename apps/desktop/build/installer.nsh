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
