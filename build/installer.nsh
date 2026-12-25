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
  Var hiveHas${KEY}   ; 1: already on this Windows
  Var hiveBox${KEY}   ; its checkbox
  Var hiveLine${KEY}  ; the line under it
  Var hiveState${KEY} ; "" not chosen, then wait, run, and one of done, fail, skip
  Var hiveRow${KEY}   ; its state's label on the installing page
!macroend
!insertmacro hiveForEachTool hiveToolVariables

Var hiveHasWsl ; 1: WSL lists a distro
Var hiveWinget ; its full path, "" without it
Var hivePage      ; "" until the Hive is installed, then run, end
Var hiveRunning   ; the key of the tool being installed, "" with none
Var hiveProcess   ; that winget's handle
Var hivePid
Var hiveIsLeaving ; 1: the installing page is on its way out
Var hiveNextWidth ; the Next button's own, in pixels
Var hiveNextHeight
Var hiveBar
Var hiveRow

!define MUI_CUSTOMFUNCTION_ABORT hiveUserAbort

; Never elevated, silent or not: assisted mode would still ask for it on /allusers, and in a silent install when the registry names a
; copy for the whole machine. No page has run yet, and a silent install runs none
!macro customInit
  ${If} ${isForAllUsers}
    SetErrorLevel 2
    Quit
  ${EndIf}
  StrCpy $hasPerMachineInstallation "0"
  !insertmacro setInstallModePerUser
!macroend

; Always this user: the page that asks for whom to install skips itself
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; The template inserts this after the pages, the languages and the plugin folders
!macro customHeader
  AutoCloseWindow true ; the copy's page goes on by itself
  !include installer-strings.nsh
  !include installer-detect.nsh
  !include installer-tools.nsh
  !include installer-run.nsh
!macroend

!macro customPageAfterChangeDir
  Page custom hiveToolsPage hiveToolsLeave " "
!macroend

!macro customFinishPage
  Page custom hiveRunPage hiveRunLeave " "
  Page custom hiveEndPage hiveEndLeave " " /ENABLECANCEL ; or NSIS greys the window's close button on the last page
!macroend

!endif
