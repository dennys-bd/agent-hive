; What this Windows already has (#1351), by the Hive's own rules: src/wsl/wsl-host.ts, src/posix-shell.ts, src/exec-path.ts,
; src/agents/command.ts and src/machine-local-winget.ts. Anything that fails reads as not there.

; In: $R0, a file name. Out: $R1, its full path in PATH's folders, or "". PATH stays in a buffer of its own: it may be longer than an NSIS string
Function hiveSearchPath
  StrCpy $R1 ""
  System::Call 'kernel32::GetEnvironmentVariableW(w "PATH", p 0, i 0) i.r1'
  ${If} $1 = 0
    Return
  ${EndIf}
  IntOp $2 $1 * 2
  System::Alloc $2
  Pop $3
  System::Call 'kernel32::GetEnvironmentVariableW(w "PATH", p r3, i r1) i'
  System::Call 'kernel32::SearchPathW(p r3, w R0, p 0, i ${NSIS_MAX_STRLEN}, w .R1, p 0) i.r4'
  System::Free $3
  ${If} $4 = 0
  ${OrIf} $4 >= ${NSIS_MAX_STRLEN}
    StrCpy $R1 ""
  ${EndIf}
FunctionEnd

; Claude's own installer leaves claude.exe in the profile's .local\bin, often off PATH
!macro hiveTryExtension EXTENSION
  ${If} $R3 = 0
    StrCpy $R0 "$R2.${EXTENSION}"
    Call hiveSearchPath
    ${If} $R1 != ""
      StrCpy $R3 1
    ${ElseIf} $R2 == "claude"
    ${AndIf} ${FileExists} "$PROFILE\.local\bin\$R0"
      StrCpy $R3 1
    ${EndIf}
  ${EndIf}
!macroend

; In: $R2, a command's name. Out: $R3, 1 when Windows could start it
Function hiveFindCommand
  StrCpy $R3 0
  !insertmacro hiveTryExtension "com"
  !insertmacro hiveTryExtension "exe"
  !insertmacro hiveTryExtension "bat"
  !insertmacro hiveTryExtension "cmd"
FunctionEnd

!macro hiveFindAgent KEY COMMAND
  StrCpy $R2 "${COMMAND}"
  Call hiveFindCommand
  StrCpy $hiveHas${KEY} $R3
!macroend

; In: $2, a path of Git's root, which may hold .. or forward slashes
Function hiveCheckGitRoot
  System::Call 'kernel32::GetFullPathNameW(w r2, i ${NSIS_MAX_STRLEN}, w .r3, p 0) i'
  ${If} ${FileExists} "$3\bin\sh.exe"
  ${OrIf} ${FileExists} "$3\usr\bin\sh.exe"
    StrCpy $hiveHasGit 1
  ${EndIf}
FunctionEnd

; Git for Windows is its sh.exe, three folders above git's exec path. A git without one does not serve the Hive
Function hiveFindGit
  StrCpy $hiveHasGit 0
  StrCpy $R0 "git.exe"
  Call hiveSearchPath
  ${If} $R1 == ""
    Return
  ${EndIf}
  ; its usual place, <root>\cmd\git.exe, first: nsExec misreads an accent in what git prints, as in a profile folder's name
  ; Only there: a Cygwin or MSYS2 git has a sh.exe near it too, and does not serve the Hive
  StrCpy $2 $R1 "" -12
  ${If} $2 == "\cmd\git.exe"
    StrCpy $2 "$R1\..\.."
    Call hiveCheckGitRoot
  ${EndIf}
  ${If} $hiveHasGit = 1
    Return
  ${EndIf}
  nsExec::ExecToStack /TIMEOUT=10000 '"$R1" --exec-path'
  Pop $0
  Pop $1
  ${If} $0 != "0"
    Return
  ${EndIf}
  ${Do}
    StrCpy $2 $1 1 -1
    ${If} $2 != "$\n"
    ${AndIf} $2 != "$\r"
      ${Break}
    ${EndIf}
    StrCpy $1 $1 -1
  ${Loop}
  ${If} $1 == ""
    Return
  ${EndIf}
  StrCpy $2 "$1\..\..\.."
  Call hiveCheckGitRoot
FunctionEnd

; winget.exe is an app execution alias: a reparse point, which FileExists accepts and a lookup by PATH may not
Function hiveFindWinget
  StrCpy $R0 "winget.exe"
  Call hiveSearchPath
  StrCpy $hiveWinget $R1
  ${If} $hiveWinget == ""
  ${AndIf} ${FileExists} "$LOCALAPPDATA\Microsoft\WindowsApps\winget.exe"
    StrCpy $hiveWinget "$LOCALAPPDATA\Microsoft\WindowsApps\winget.exe"
  ${EndIf}
FunctionEnd

; WSL counts when it lists a distro. The registry holds that list; wsl.exe would need a time limit and may hang where WSL is not installed.
; test/wsl-real/installer.test.ts holds the two together
Function hiveFindWsl
  StrCpy $hiveHasWsl 0
  StrCpy $0 0
  ${Do}
    EnumRegKey $1 HKCU "Software\Microsoft\Windows\CurrentVersion\Lxss" $0
    ${If} $1 == ""
      ${Break}
    ${EndIf}
    ReadRegDWORD $2 HKCU "Software\Microsoft\Windows\CurrentVersion\Lxss\$1" "State"
    ReadRegStr $3 HKCU "Software\Microsoft\Windows\CurrentVersion\Lxss\$1" "DistributionName"
    ${If} $2 = 1
    ${AndIf} $3 != ""
      StrCpy $hiveHasWsl 1
      ${Break}
    ${EndIf}
    IntOp $0 $0 + 1
  ${Loop}
FunctionEnd

Function hiveDetect
  ; a relative folder of PATH resolves against the working folder, which is where the installer was opened from: a downloads folder
  InitPluginsDir
  SetOutPath $PLUGINSDIR
  Call hiveFindWsl
  Call hiveFindWinget
  Call hiveFindGit
  !insertmacro hiveFindAgent Claude "claude"
  !insertmacro hiveFindAgent Codex "codex"
  !insertmacro hiveFindAgent Copilot "copilot"
  SetOutPath $TEMP ; Windows cannot delete the plugins folder while it is the working one
FunctionEnd
