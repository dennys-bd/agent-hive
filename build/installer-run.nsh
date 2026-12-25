; After the Hive is installed (#1351): winget runs once per chosen tool, hidden, on a page whose timer watches it, so the window answers and
; the tools can be skipped. Then the page that says how it ended. Nothing here can fail the Hive's install, which is over.

!define HIVE_WINGET_FLAGS "-e --source winget --silent --accept-package-agreements --accept-source-agreements"
; winget's codes for a package that is there already, as src/machine-local-winget.ts: no applicable update, already installed, another
; version installed
!define HIVE_ALREADY_NO_UPDATE 0x8A15002B
!define HIVE_ALREADY_INSTALLED 0x8A150061
!define HIVE_ALREADY_OTHER_VERSION 0x8A15010D
!define HIVE_CREATE_NO_WINDOW 0x08000000
!define HIVE_NEXT_PAGE 0x408 ; NSIS' own message for "go to the next page"
!define HIVE_TICK_MS 250
!define HIVE_SIZE_ONLY 0x16 ; SWP_NOMOVE, SWP_NOZORDER and SWP_NOACTIVATE
!define HIVE_BAD "B3261E"

; In: $R0, a winget id. Out: $hiveProcess, 0 when it did not start, and $hivePid
Function hiveStartWinget
  StrCpy $hiveProcess 0
  StrCpy $1 '"$hiveWinget" install --id $R0 ${HIVE_WINGET_FLAGS}'
  StrCpy $2 $PLUGINSDIR ; never where the installer was opened from: an installer may load a file from there
  ; STARTUPINFOW, 68 bytes on x86, and PROCESS_INFORMATION
  System::Call '*(i 68, p 0, p 0, p 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, p 0, p 0, p 0, p 0) p.r3'
  System::Call '*(p 0, p 0, i 0, i 0) p.r4'
  System::Call 'kernel32::CreateProcessW(p 0, w r1, p 0, p 0, i 0, i ${HIVE_CREATE_NO_WINDOW}, p 0, w r2, p r3, p r4) i.r5'
  ${If} $5 <> 0
    System::Call '*$4(p .r6, p .r7, i .r8, i .r9)'
    StrCpy $hiveProcess $6
    StrCpy $hivePid $8
    System::Call 'kernel32::CloseHandle(p r7)'
  ${EndIf}
  System::Free $3
  System::Free $4
FunctionEnd

!macro hiveStartIfWaiting KEY NAME ID
  ${If} $hiveRunning == ""
  ${AndIf} $hiveState${KEY} == "wait"
    StrCpy $R0 "${ID}"
    Call hiveStartWinget
    ${If} $hiveProcess = 0
      StrCpy $hiveState${KEY} "fail"
    ${Else}
      StrCpy $hiveState${KEY} "run"
      StrCpy $hiveRunning "${KEY}"
    ${EndIf}
  ${EndIf}
!macroend

; Starts the first tool still waiting. One that cannot start has failed, and the next is tried
Function hiveStartNext
  !insertmacro hiveForEachTool hiveStartIfWaiting
FunctionEnd

; In: $0, a state. Out: $1, its words
Function hiveStateWords
  ${Select} $0
    ${Case} "wait"
      StrCpy $1 "$(hiveWait)"
    ${Case} "run"
      StrCpy $1 "$(hiveRun)"
    ${Case} "done"
      StrCpy $1 "$(hiveDone)"
    ${CaseElse}
      StrCpy $1 "$(hiveMissed)"
  ${EndSelect}
FunctionEnd

; One line, name and state, at $R5. Out: $hiveRow, the state's label
!macro hiveRowAt NAME STATE
  ${NSD_CreateLabel} 0 $R5u 100u 10u "${NAME}"
  Pop $0
  ${NSD_CreateLabel} 100u $R5u 200u 10u "${STATE}"
  Pop $hiveRow
  ${NSD_AddStyle} $hiveRow ${SS_RIGHT}
  IntOp $R5 $R5 + 12
!macroend

!macro hiveRunRow KEY NAME ID
  ${If} $hiveState${KEY} != ""
    !insertmacro hiveRowAt "${NAME}" ""
    StrCpy $hiveRow${KEY} $hiveRow
  ${EndIf}
!macroend

; $R7 counts the lines, $R8 the ones that ended
!macro hiveRefreshRow KEY NAME ID
  ${If} $hiveState${KEY} != ""
    IntOp $R7 $R7 + 1
    ${If} $hiveState${KEY} != "wait"
    ${AndIf} $hiveState${KEY} != "run"
      IntOp $R8 $R8 + 1
    ${EndIf}
    StrCpy $0 $hiveState${KEY}
    Call hiveStateWords
    ${NSD_SetText} $hiveRow${KEY} $1
  ${EndIf}
!macroend

; The states and the bar, which stands in the middle of the tool being installed
Function hiveRefresh
  StrCpy $R7 1
  StrCpy $R8 1
  !insertmacro hiveForEachTool hiveRefreshRow
  IntOp $0 $R8 * 100
  IntOp $0 $0 + 50
  IntOp $0 $0 / $R7
  ${If} $0 > 100
    StrCpy $0 100
  ${EndIf}
  ${NSD_ProgressBar_SetPos} $hiveBar $0
FunctionEnd

; Asks NSIS for the next page, once: a second message would skip the end page. Posted, since it may come from the page's own timer
Function hiveGoOn
  ${If} $hiveIsLeaving = 1
    Return
  ${EndIf}
  StrCpy $hiveIsLeaving 1
  EnableWindow $mui.Button.Next 0
  System::Call 'user32::PostMessageW(p $HWNDPARENT, i ${HIVE_NEXT_PAGE}, p 1, p 0)'
FunctionEnd

!macro hiveEndRunning KEY NAME ID
  ${If} $hiveRunning == "${KEY}"
    StrCpy $hiveState${KEY} $2
  ${EndIf}
!macroend

Function hiveTick
  ${If} $hiveIsLeaving = 1
    Return
  ${EndIf}
  ${If} $hiveRunning != ""
    System::Call 'kernel32::WaitForSingleObject(p $hiveProcess, i 0) i.r0'
    ${If} $0 <> 0
      Return
    ${EndIf}
    StrCpy $1 1
    System::Call 'kernel32::GetExitCodeProcess(p $hiveProcess, *i .r1) i'
    System::Call 'kernel32::CloseHandle(p $hiveProcess)'
    StrCpy $2 "fail"
    ${If} $1 = 0
    ${OrIf} $1 = ${HIVE_ALREADY_NO_UPDATE}
    ${OrIf} $1 = ${HIVE_ALREADY_INSTALLED}
    ${OrIf} $1 = ${HIVE_ALREADY_OTHER_VERSION}
      StrCpy $2 "done"
    ${EndIf}
    !insertmacro hiveForEachTool hiveEndRunning
    StrCpy $hiveRunning ""
    Call hiveStartNext
    Call hiveRefresh
  ${EndIf}
  ${If} $hiveRunning == ""
    Call hiveGoOn
  ${EndIf}
FunctionEnd

; In: $0, a width. The place of the button does not change
Function hiveSizeNext
  System::Call 'user32::SetWindowPos(p $mui.Button.Next, p 0, i 0, i 0, i r0, i $hiveNextHeight, i ${HIVE_SIZE_ONLY})'
FunctionEnd

; "Skip the tools" does not fit the button in Portuguese: it takes the hidden Cancel's place too
Function hiveWidenNext
  System::Call '*(i 0, i 0, i 0, i 0) p.r1' ; a RECT: left, top, right, bottom
  System::Call 'user32::GetWindowRect(p $mui.Button.Next, p r1)'
  System::Call '*$1(i .r2, i .r3, i .r4, i .r5)'
  IntOp $hiveNextWidth $4 - $2
  IntOp $hiveNextHeight $5 - $3
  System::Call 'user32::GetWindowRect(p $mui.Button.Cancel, p r1)'
  System::Call '*$1(i .r6, i .r7, i .r8, i .r9)'
  System::Free $1
  IntOp $0 $8 - $2
  Call hiveSizeNext
FunctionEnd

Function hiveRunPage
  ; none chosen, or the tools page was not shown
  ${If} "$hiveStateGit$hiveStateClaude$hiveStateCodex$hiveStateCopilot" == ""
    Abort
  ${EndIf}
  StrCpy $hivePage "run"
  StrCpy $hiveIsLeaving 0
  StrCpy $hiveRunning ""
  !insertmacro MUI_HEADER_TEXT "$(hiveInstalling)" ""
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateProgressBar} 0 0 100% 10u ""
  Pop $hiveBar
  StrCpy $R5 18
  !insertmacro hiveRowAt "${PRODUCT_NAME}" "$(hiveDone)"
  !insertmacro hiveForEachTool hiveRunRow
  IntOp $R5 $R5 + 6
  ${NSD_CreateLabel} 0 $R5u 100% 10u "$(hivePermission)"
  Pop $0
  Call hiveStartNext
  Call hiveRefresh
  ShowWindow $mui.Button.Back ${SW_HIDE}
  ${NSD_SetText} $mui.Button.Next "$(hiveSkip)"
  EnableWindow $mui.Button.Next 1
  ; hidden, not disabled: the window's own close button works only while this one is enabled
  EnableWindow $mui.Button.Cancel 1
  ShowWindow $mui.Button.Cancel ${SW_HIDE}
  Call hiveWidenNext
  ${NSD_CreateTimer} hiveTick ${HIVE_TICK_MS}
  nsDialogs::Show
FunctionEnd

!macro hiveSkipRest KEY NAME ID
  ${If} $hiveState${KEY} == "wait"
  ${OrIf} $hiveState${KEY} == "run"
    StrCpy $hiveState${KEY} "skip"
  ${EndIf}
!macroend

; Every way out of the installing page: the tools ended, "Skip the tools", or the window's close button
Function hiveRunLeave
  StrCpy $hiveIsLeaving 1
  ${NSD_KillTimer} hiveTick
  ${If} $hiveRunning != ""
    nsExec::Exec /TIMEOUT=10000 '"$SYSDIR\taskkill.exe" /T /F /PID $hivePid'
    Pop $0
    System::Call 'kernel32::CloseHandle(p $hiveProcess)'
    StrCpy $hiveRunning ""
  ${EndIf}
  !insertmacro hiveForEachTool hiveSkipRest
  StrCpy $0 $hiveNextWidth
  Call hiveSizeNext
FunctionEnd

; Git's failure says more than another's, and an agent without its Git says so. $R8 becomes 1 with a missed agent
!macro hiveEndRow KEY NAME ID
  ${If} $hiveState${KEY} != ""
    StrCpy $0 $hiveState${KEY}
    Call hiveStateWords
    ${If} "${KEY}" == "Git"
      ${If} $0 == "fail"
        StrCpy $1 "$(hiveGitFailed)"
      ${EndIf}
    ${ElseIf} $0 != "done"
      StrCpy $R8 1
    ${ElseIf} $R7 = 1
      StrCpy $1 "$(hiveLacksGit)"
    ${EndIf}
    !insertmacro hiveRowAt "${NAME}" $1
    ${If} $hiveState${KEY} == "fail"
      SetCtlColors $hiveRow ${HIVE_BAD} transparent
    ${EndIf}
  ${EndIf}
!macroend

; In: $R7, 1 when Git was missed, and $R8, 1 when an agent was. Out: $0, where to try again, "" when nothing was missed
Function hiveAgainWords
  StrCpy $0 ""
  ${If} $R7 = 0
  ${AndIf} $R8 = 0
    Return
  ${EndIf}
  ${If} $hiveHasWsl = 1
    StrCpy $0 "$(hiveAgainWsl)"
  ${ElseIf} $R8 = 0
    StrCpy $0 "$(hiveAgainGit)"
  ${ElseIf} $R7 = 0
    StrCpy $0 "$(hiveAgainAgent)"
  ${Else}
    StrCpy $0 "$(hiveAgainBoth)"
  ${EndIf}
FunctionEnd

; A two-line text at $R5, nothing for ""
!macro hiveParagraph TEXT
  ${If} "${TEXT}" != ""
    IntOp $R5 $R5 + 6
    ${NSD_CreateLabel} 0 $R5u 100% 18u "${TEXT}"
    Pop $1
    IntOp $R5 $R5 + 18
  ${EndIf}
!macroend

Function hiveEndPage
  ${If} ${isUpdated}
    Abort
  ${EndIf}
  StrCpy $hivePage "end"
  !insertmacro MUI_HEADER_TEXT "$(hiveEnd)" ""
  nsDialogs::Create 1018
  Pop $0
  StrCpy $R5 0
  StrCpy $R7 0
  StrCpy $R8 0
  ${If} $hiveStateGit == "fail"
  ${OrIf} $hiveStateGit == "skip"
    StrCpy $R7 1
  ${EndIf}
  !insertmacro hiveForEachTool hiveEndRow
  ${If} $R5 = 0
    !insertmacro hiveSay "$(hiveNoneWsl)" "$(hiveNone)"
    !insertmacro hiveParagraph $0
  ${EndIf}
  Call hiveAgainWords
  !insertmacro hiveParagraph $0
  ${If} $hiveHasWsl = 0
  ${AndIf} $hiveHasGit = 0
  ${AndIf} $hiveStateGit == ""
    ${If} $hiveWinget == ""
      !insertmacro hiveParagraph "$(hiveNeedGitPage)"
    ${Else}
      !insertmacro hiveParagraph "$(hiveNeedGit)"
    ${EndIf}
  ${EndIf}
  ShowWindow $mui.Button.Back ${SW_HIDE}
  ${NSD_SetText} $mui.Button.Next "$(hiveOpen)"
  EnableWindow $mui.Button.Next 1
  ${NSD_SetText} $mui.Button.Cancel "$(hiveClose)"
  EnableWindow $mui.Button.Cancel 1
  ShowWindow $mui.Button.Cancel ${SW_SHOW}
  nsDialogs::Show
FunctionEnd

; "Open the Hive". Not the template's StartApp macro: it declares a variable, and the install section has inserted it already
Function hiveEndLeave
  ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
FunctionEnd

; Cancel, the window's close button and Esc. On the installing page they skip the tools; on the end page the install went well
Function hiveUserAbort
  ${If} $hivePage == "run"
    Call hiveGoOn
    Abort
  ${ElseIf} $hivePage == "end"
    SetErrorLevel 0
  ${EndIf}
FunctionEnd
