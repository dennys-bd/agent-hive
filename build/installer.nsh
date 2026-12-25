; What the Windows installer adds to electron-builder's assisted NSIS template (#1351). The template compiles this file twice, for the
; uninstaller and for the installer, and reads it before the plugin folders are known: code that calls a plugin goes in a macro.

; The one-click build's two names. Assisted mode would install new copies into Programs\Agent Hive, and forget the app's data folder in
; what --delete-app-data removes
!undef APP_FILENAME
!define APP_FILENAME "${APP_PACKAGE_NAME}"
!define APP_PRODUCT_FILENAME "${PRODUCT_FILENAME}"

!ifndef BUILD_UNINSTALLER

!include nsDialogs.nsh

; The tools offered, in the order they are installed. The ids are src/winget.ts' (test/installer-nsh.test.ts)
!macro hiveForEachTool MACRO
  !insertmacro ${MACRO} Git "Git for Windows" "Git.Git"
  !insertmacro ${MACRO} Claude "Claude Code" "Anthropic.ClaudeCode"
  !insertmacro ${MACRO} Codex "Codex" "OpenAI.Codex"
  !insertmacro ${MACRO} Copilot "GitHub Copilot CLI" "GitHub.Copilot"
!macroend

!macro hiveToolVariables KEY NAME ID
  Var hiveHas${KEY}  ; 1: already on this Windows
  Var hiveBox${KEY}  ; its checkbox
  Var hiveLine${KEY} ; the line under it
!macroend
!insertmacro hiveForEachTool hiveToolVariables

Var hiveHasWsl ; 1: WSL lists a distro
Var hiveWinget ; its full path, "" without it

; Always this user: the page that asks for whom to install skips itself
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; The template inserts this after the pages, the languages and the plugin folders
!macro customHeader
  !include installer-strings.nsh
  !include installer-detect.nsh
  !include installer-tools.nsh
!macroend

!macro customPageAfterChangeDir
  Page custom hiveToolsPage "" " "
!macroend

!endif
