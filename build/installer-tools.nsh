; The page that offers the tools, before the Hive is copied (#1351)

; Leaves WITH_WSL or WITHOUT_WSL in $0
!macro hiveSay WITH_WSL WITHOUT_WSL
  ${If} $hiveHasWsl = 1
    StrCpy $0 "${WITH_WSL}"
  ${Else}
    StrCpy $0 "${WITHOUT_WSL}"
  ${EndIf}
!macroend

; One tool: its checkbox at $R5, its line below. A tool already there is ticked and cannot be changed; with no winget none can
!macro hiveToolRow KEY NAME ID
  ${NSD_CreateCheckbox} 0 $R5u 190u 10u "${NAME}"
  Pop $hiveBox${KEY}
  ${NSD_OnClick} $hiveBox${KEY} hiveBoxClick
  IntOp $R6 $R5 + 10
  ${NSD_CreateLabel} 12u $R6u 288u 9u ""
  Pop $hiveLine${KEY}
  ${If} $hiveWinget == ""
    EnableWindow $hiveBox${KEY} 0
  ${ElseIf} $hiveHas${KEY} = 1
    ${NSD_Check} $hiveBox${KEY}
    EnableWindow $hiveBox${KEY} 0
    ${NSD_CreateLabel} 200u $R5u 100u 10u "$(hiveAlready)"
    Pop $0
    ${NSD_AddStyle} $0 ${SS_RIGHT}
  ${EndIf}
  IntOp $R5 $R5 + 20
!macroend

; $R4 becomes 1 when this agent is to be installed
!macro hiveNeedsGit KEY
  ${If} $hiveHas${KEY} = 0
    ${NSD_GetState} $hiveBox${KEY} $0
    ${If} $0 = ${BST_CHECKED}
      StrCpy $R4 1
    ${EndIf}
  ${EndIf}
!macroend

; An agent uses Git for Windows: one ticked ticks it and holds it. Released, Git stays ticked
Function hiveHoldGit
  ${If} $hiveWinget == ""
  ${OrIf} $hiveHasGit = 1
    Return
  ${EndIf}
  StrCpy $R4 0
  !insertmacro hiveNeedsGit Claude
  !insertmacro hiveNeedsGit Codex
  !insertmacro hiveNeedsGit Copilot
  ${If} $R4 = 1
    ${NSD_Check} $hiveBoxGit
    EnableWindow $hiveBoxGit 0
  ${Else}
    EnableWindow $hiveBoxGit 1
  ${EndIf}
FunctionEnd

; In: $0, the line of an agent to install. One already there brings nothing with it
!macro hiveDescribeAgent KEY
  ${If} $hiveHas${KEY} = 1
    ${NSD_SetText} $hiveLine${KEY} "$(hiveAgentLine)"
  ${Else}
    ${NSD_SetText} $hiveLine${KEY} $0
  ${EndIf}
!macroend

; Each line under a name. An agent's says that Git comes with it, unless Git is there, cannot be installed, or is ticked with no WSL,
; where it is the default
Function hiveDescribe
  !insertmacro hiveSay "$(hiveGitLineWsl)" "$(hiveGitLine)"
  ${NSD_SetText} $hiveLineGit $0
  ${NSD_GetState} $hiveBoxGit $1
  StrCpy $0 "$(hiveAgentGitLine)"
  ${If} $hiveWinget == ""
  ${OrIf} $hiveHasGit = 1
    StrCpy $0 "$(hiveAgentLine)"
  ${ElseIf} $hiveHasWsl = 0
  ${AndIf} $1 = ${BST_CHECKED}
    StrCpy $0 "$(hiveAgentLine)"
  ${EndIf}
  !insertmacro hiveDescribeAgent Claude
  !insertmacro hiveDescribeAgent Codex
  !insertmacro hiveDescribeAgent Copilot
FunctionEnd

Function hiveBoxClick
  Pop $0 ; the checkbox, which nsDialogs pushes
  Call hiveHoldGit
  Call hiveDescribe
FunctionEnd

Function hiveOpenGitPage
  Pop $0
  ExecShell "open" "https://gitforwindows.org"
FunctionEnd

; The text above the tools. Out: $R5, where the first tool goes
Function hiveToolsNote
  ${If} $hiveWinget != ""
    !insertmacro hiveSay "$(hiveNoteWsl)" "$(hiveNote)"
    ${NSD_CreateLabel} 0 0 100% 18u $0
    Pop $0
    StrCpy $R5 24
    Return
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 18u "$(hiveNoWinget)"
  Pop $0
  ${NSD_CreateLink} 0 18u 100% 10u "gitforwindows.org"
  Pop $0
  ${NSD_OnClick} $0 hiveOpenGitPage
  !insertmacro hiveSay "$(hiveNoWingetWsl)" "$(hiveNote)"
  ${NSD_CreateLabel} 0 30u 100% 18u $0
  Pop $0
  StrCpy $R5 52
FunctionEnd

Function hiveToolsPage
  ${If} ${isUpdated}
    Abort
  ${EndIf}
  Call hiveDetect
  !insertmacro hiveSay "$(hiveToolsWsl)" "$(hiveTools)"
  StrCpy $1 $0
  !insertmacro hiveSay "$(hiveToolsSubWsl)" "$(hiveToolsSub)"
  !insertmacro MUI_HEADER_TEXT $1 $0
  nsDialogs::Create 1018
  Pop $0
  Call hiveToolsNote
  !insertmacro hiveForEachTool hiveToolRow
  ${If} $hiveHasWsl = 0
  ${AndIf} $hiveWinget != ""
    ${NSD_Check} $hiveBoxGit
  ${EndIf}
  Call hiveHoldGit
  Call hiveDescribe
  ShowWindow $mui.Button.Back ${SW_HIDE}
  ${NSD_SetText} $mui.Button.Next "$(hiveInstall)"
  nsDialogs::Show
FunctionEnd

!macro hiveChoose KEY NAME ID
  StrCpy $hiveState${KEY} ""
  ${NSD_GetState} $hiveBox${KEY} $0
  ${If} $0 = ${BST_CHECKED}
  ${AndIf} $hiveHas${KEY} = 0
    StrCpy $hiveState${KEY} "wait"
  ${EndIf}
!macroend

Function hiveToolsLeave
  !insertmacro hiveForEachTool hiveChoose
FunctionEnd
