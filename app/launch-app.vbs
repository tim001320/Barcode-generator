' Barcode Studio - direct launcher
' Opens the app page directly, with no black console window.
' Also keeps the desktop "Use" shortcut alive (creates/repairs it if missing).
Option Explicit
Dim sh, fso, folder, exe, url, http, running
Dim linkName
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
folder = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\"))
exe = folder & "BarcodeStudio.exe"
url = "http://localhost:8765/index.html?direct=1#generate"
linkName = ChrW(&H6761) & ChrW(&H7801) & ChrW(&H5DE5) & ChrW(&H574A) & ".lnk"

If Not fso.FileExists(exe) Then
  MsgBox "BarcodeStudio.exe not found next to this launcher.", 16, "Barcode Studio"
  WScript.Quit 1
End If

EnsureDesktopShortcut()

' If the local server is already running, just open the usage page.
running = False
On Error Resume Next
Set http = CreateObject("MSXML2.XMLHTTP")
http.Open "GET", url, False
http.Send
If Err.Number = 0 Then
  If http.Status = 200 Then running = True
End If
Err.Clear
On Error Goto 0

If running Then
  sh.Run """" & url & """", 1, False
  WScript.Quit 0
End If

' 0 = hidden window: no console; the EXE opens the browser on the app page.
sh.Run """" & exe & """", 0, False
WScript.Quit 0

Function DesktopFolder()
  Dim p, u
  u = sh.ExpandEnvironmentStrings("%USERPROFILE%")
  p = u & "\Desktop"
  If Not fso.FolderExists(p) Then p = u & "\OneDrive\Desktop"
  If Not fso.FolderExists(p) Then p = u & "\OneDrive - Personal\Desktop"
  If Not fso.FolderExists(p) Then p = sh.SpecialFolders("Desktop")
  DesktopFolder = p
End Function

Sub EnsureDesktopShortcut()
  Dim desk, lnkPath, oldPath, oldPath2, lnk, needSave
  desk = DesktopFolder()
  If desk = "" Then Exit Sub
  If Not fso.FolderExists(desk) Then Exit Sub
  lnkPath = desk & "\" & linkName
  oldPath = desk & "\" & ChrW(&H4F7F) & ChrW(&H7528) & ChrW(&H6761) & ChrW(&H7801) & ChrW(&H5DE5) & ChrW(&H574A) & ".lnk"
  oldPath2 = desk & "\" & ChrW(&H6761) & ChrW(&H7801) & ChrW(&H751F) & ChrW(&H6210) & ChrW(&H5668) & ".lnk"
  needSave = False
  On Error Resume Next
  If fso.FileExists(oldPath) Then fso.DeleteFile oldPath, True
  If fso.FileExists(oldPath2) Then fso.DeleteFile oldPath2, True
  Err.Clear : On Error Goto 0
  On Error Resume Next
  Set lnk = sh.CreateShortcut(lnkPath)
  If Err.Number <> 0 Then
    Err.Clear : On Error Goto 0
    Exit Sub
  End If
  If Not fso.FileExists(lnkPath) Then
    needSave = True
  ElseIf LCase(lnk.TargetPath) <> LCase(WScript.ScriptFullName) Then
    needSave = True
  End If
  If needSave Then
    lnk.TargetPath = WScript.ScriptFullName
    lnk.WorkingDirectory = folder
    If fso.FileExists(folder & "icons\barcode-generator.ico") Then
      lnk.IconLocation = folder & "icons\barcode-generator.ico,0"
    Else
      lnk.IconLocation = folder & "icons\app.ico,0"
    End If
    lnk.Description = "Barcode Studio - Use"
    lnk.Save
  End If
  Err.Clear
  On Error Goto 0
End Sub
