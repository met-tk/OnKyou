#ifndef AppVersion
  #error AppVersion is required
#endif
#ifndef SourceDir
  #error SourceDir is required
#endif
#ifndef OutputPath
  #error OutputPath is required
#endif
#define AppGuid "{8A6E4D19-5C3B-4E92-9B14-6D8F207C5A31}"
#define UninstallKey "Software\Microsoft\Windows\CurrentVersion\Uninstall\" + AppGuid + "_is1"

[Setup]
AppId={{8A6E4D19-5C3B-4E92-9B14-6D8F207C5A31}
AppName=音境 OnKyou
AppVersion={#AppVersion}
AppVerName=音境 OnKyou {#AppVersion}
AppPublisher=OnKyou
VersionInfoVersion={#AppVersion}.0
VersionInfoDescription=音境 OnKyou 安装程序
VersionInfoProductName=音境 OnKyou
DefaultDirName={localappdata}\Programs\OnKyou
DefaultGroupName=音境 OnKyou
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.19041
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableWelcomePage=yes
DisableReadyPage=no
AllowNoIcons=no
UsePreviousAppDir=no
UsePreviousTasks=yes
UninstallDisplayName=音境 OnKyou
UninstallDisplayIcon={app}\OnKyou.exe
UninstallLogMode=append
UninstallLogging=no
SetupLogging=no
CloseApplications=yes
RestartApplications=no
SetupMutex=OnKyouSetup
WizardStyle=modern dark
WizardSizePercent=115
SetupIconFile=..\public\icon.ico
WizardSmallImageFile=..\public\icon.png
InfoBeforeFile=information.txt
OutputDir={#OutputPath}
OutputBaseFilename=OnKyou-{#AppVersion}-setup-win-x64
Compression=lzma2/normal
SolidCompression=yes
LZMAUseSeparateProcess=yes
LZMADictionarySize=32768
LZMANumFastBytes=64

[Languages]
Name: "zhcn"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[Messages]
ConfirmUninstall=确定要卸载音境吗？%n%n这会删除音境的设置、收藏、播放列表、播放进度、自定义封面及缓存。%n导入的音声原文件不会被删除。%n%n如需保留记录，请先退出音境并备份 %%LOCALAPPDATA%%\OnKyou。
FinishedHeadingLabel=音境已准备就绪
FinishedLabel=音境已安装到你的电脑。可以打开程序并添加音声文件夹。

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "快捷方式："; Flags: unchecked

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Excludes: "data,installed.json,README.txt"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "installed.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "information.txt"; DestDir: "{app}"; DestName: "使用与卸载说明.txt"; Flags: ignoreversion
Source: "..\.tools\innosetup\app\License.txt"; DestDir: "{app}\licenses"; DestName: "Inno-Setup.txt"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\音境 OnKyou"; Filename: "{app}\OnKyou.exe"; AppUserModelID: "com.onkyou.desktop"
Name: "{autodesktop}\音境 OnKyou"; Filename: "{app}\OnKyou.exe"; Tasks: desktopicon; AppUserModelID: "com.onkyou.desktop"

[Run]
Filename: "{app}\OnKyou.exe"; Description: "打开音境"; Flags: nowait postinstall skipifsilent

[Code]
const
  OwnedId = 'com.onkyou.desktop';
  InvalidHandle = $FFFFFFFF;
var
  UninstallLock: THandle;

function CreateFileW(Name: String; Access, Share: LongWord; Security: NativeInt;
  Creation, Flags: LongWord; Template: THandle): THandle;
  external 'CreateFileW@kernel32.dll stdcall';
function CloseHandle(Handle: THandle): Boolean;
  external 'CloseHandle@kernel32.dll stdcall';
function GetFileAttributesW(Name: String): LongWord;
  external 'GetFileAttributesW@kernel32.dll stdcall';

function PlainAncestors(P: String): Boolean;
var Parent: String; Attributes: LongWord;
begin
  Result := False;
  while Length(P) > 3 do begin
    Attributes := GetFileAttributesW(P);
    if (Attributes <> $FFFFFFFF) and ((Attributes and $400) <> 0) then Exit;
    Parent := ExtractFileDir(P);
    if CompareText(Parent, P) = 0 then Break;
    P := Parent;
  end;
  Result := True;
end;

function DataPath: String;
begin
  Result := ExpandConstant('{localappdata}\OnKyou');
end;

function UpdateReadyMemo(Space, NewLine, MemoUserInfoInfo, MemoDirInfo,
  MemoTypeInfo, MemoComponentsInfo, MemoGroupInfo, MemoTasksInfo: String): String;
begin
  Result := '音境 OnKyou {#AppVersion}' + NewLine + NewLine +
    '程序位置：' + NewLine + Space + ExpandConstant('{app}') + NewLine + NewLine +
    '应用数据：' + NewLine + Space + DataPath + NewLine + NewLine +
    '仅为当前 Windows 用户安装，并添加开始菜单快捷方式。' + NewLine +
    '覆盖升级将保留收藏、播放列表、播放进度、自定义封面和设置。' + NewLine +
    '卸载会清理应用数据，导入的音声原文件不参与清理。';
  if MemoTasksInfo <> '' then Result := Result + NewLine + NewLine + MemoTasksInfo;
end;

function ValidData: Boolean;
var Owner: AnsiString;
begin
  Result := PlainAncestors(DataPath) and PlainAncestors(DataPath + '\.onkyou-owned');
  if not Result then Exit;
  if not DirExists(DataPath) then Exit;
  Result := LoadStringFromFile(DataPath + '\.onkyou-owned', Owner) and (Trim(String(Owner)) = OwnedId);
end;

function InstalledMarker: Boolean;
var Marker: AnsiString;
begin
  Result := PlainAncestors(ExpandConstant('{app}\installed.json')) and
    LoadStringFromFile(ExpandConstant('{app}\installed.json'), Marker) and
    (Trim(String(Marker)) = '{"appId":"com.onkyou.desktop","installed":true}');
end;

function HasEntries(Directory: String): Boolean;
var Find: TFindRec;
begin
  Result := False;
  if FindFirst(Directory + '\*', Find) then begin
    try
      repeat
        if (Find.Name <> '.') and (Find.Name <> '..') then begin Result := True; Break; end;
      until not FindNext(Find);
    finally FindClose(Find); end;
  end;
end;

function NotDowngrade: Boolean;
var OldVersion: String; OldNumber, NewNumber: Int64;
begin
  Result := True;
  if RegQueryStringValue(HKCU, '{#UninstallKey}', 'DisplayVersion', OldVersion) then begin
    if not StrToVersion(OldVersion, OldNumber) then begin Result := False; Exit; end;
    if not StrToVersion('{#AppVersion}', NewNumber) then begin Result := False; Exit; end;
    Result := ComparePackedVersion(OldNumber, NewNumber) <= 0;
  end;
end;

function NoCloseAppsRequested: Boolean;
var I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do begin
    if CompareText(ParamStr(I), '/NOCLOSEAPPLICATIONS') = 0 then begin
      Result := True;
      Exit;
    end;
  end;
end;

function ExeUnlocked(TargetExe: String): Boolean;
var Handle: THandle;
begin
  if not FileExists(TargetExe) then begin
    Result := True;
    Exit;
  end;
  Handle := CreateFileW(TargetExe, $C0000000, 0, 0, 3, 0, 0);
  if Handle <> InvalidHandle then begin
    CloseHandle(Handle);
    Result := True;
  end else
    Result := False;
end;

function AppClosed: Boolean;
var Locator, Service, Processes, Item: Variant; I: Integer; TargetExe: String;
begin
  Result := False;
  TargetExe := ExpandConstant('{app}\OnKyou.exe');
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Service := Locator.ConnectServer('', 'root\CIMV2');
    Processes := Service.ExecQuery('SELECT ExecutablePath FROM Win32_Process WHERE Name = ''OnKyou.exe''');
    for I := 0 to Processes.Count - 1 do begin
      Item := Processes.ItemIndex(I);
      if VarIsNull(Item.ExecutablePath) or VarIsEmpty(Item.ExecutablePath) then Exit;
      if CompareText(String(Item.ExecutablePath), TargetExe) = 0 then Exit;
    end;
    Result := True;
  except
    Log('Cannot verify running OnKyou processes: ' + GetExceptionMessage);
    Result := ExeUnlocked(TargetExe);
  end;
end;

procedure CleanupDaemonMeta;
var MetaFile: String;
begin
  MetaFile := DataPath + '\lan\daemon.json';
  if PlainAncestors(MetaFile) and FileExists(MetaFile) then
    DeleteFile(MetaFile);
end;

function GracefulCloseMainWindow(TargetExe: String): Boolean;
var
  Locator, Service, Processes, Item: Variant;
  I, Code, Pid: Integer;
  CmdLine, TaskKillExe: String;
begin
  Result := False;
  TaskKillExe := ExpandConstant('{sys}\taskkill.exe');
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Service := Locator.ConnectServer('', 'root\CIMV2');
    Processes := Service.ExecQuery('SELECT ProcessId, ExecutablePath, CommandLine FROM Win32_Process WHERE Name = ''OnKyou.exe''');
    for I := 0 to Processes.Count - 1 do begin
      Item := Processes.ItemIndex(I);
      if VarIsNull(Item.ExecutablePath) or VarIsEmpty(Item.ExecutablePath) then Continue;
      if CompareText(String(Item.ExecutablePath), TargetExe) <> 0 then Continue;
      CmdLine := '';
      if not (VarIsNull(Item.CommandLine) or VarIsEmpty(Item.CommandLine)) then
        CmdLine := Lowercase(String(Item.CommandLine));
      if (Pos('--type=', CmdLine) = 0) and (Pos('sync-daemon.cjs', CmdLine) = 0) then begin
        Pid := Integer(Item.ProcessId);
        if Pid > 0 then begin
          Exec(TaskKillExe, '/PID ' + IntToStr(Pid), '', SW_HIDE, ewWaitUntilTerminated, Code);
          Result := True;
        end;
      end;
    end;
  except
    Log('GracefulCloseMainWindow failed: ' + GetExceptionMessage);
  end;
end;

function HasMainGuiProcess(TargetExe: String): Boolean;
var
  Locator, Service, Processes, Item: Variant;
  I: Integer;
  CmdLine: String;
begin
  Result := False;
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Service := Locator.ConnectServer('', 'root\CIMV2');
    Processes := Service.ExecQuery('SELECT ExecutablePath, CommandLine FROM Win32_Process WHERE Name = ''OnKyou.exe''');
    for I := 0 to Processes.Count - 1 do begin
      Item := Processes.ItemIndex(I);
      if VarIsNull(Item.ExecutablePath) or VarIsEmpty(Item.ExecutablePath) then Continue;
      if CompareText(String(Item.ExecutablePath), TargetExe) <> 0 then Continue;
      CmdLine := '';
      if not (VarIsNull(Item.CommandLine) or VarIsEmpty(Item.CommandLine)) then
        CmdLine := Lowercase(String(Item.CommandLine));
      if (Pos('--type=', CmdLine) = 0) and (Pos('sync-daemon.cjs', CmdLine) = 0) then begin
        Result := True;
        Exit;
      end;
    end;
  except
    Log('HasMainGuiProcess failed: ' + GetExceptionMessage);
  end;
end;

procedure TerminateMatchingProcesses(TargetExe: String);
var
  Locator, Service, Processes, Item: Variant;
  I, Code, Pid: Integer;
  TaskKillExe: String;
begin
  TaskKillExe := ExpandConstant('{sys}\taskkill.exe');
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Service := Locator.ConnectServer('', 'root\CIMV2');
    Processes := Service.ExecQuery('SELECT ProcessId, ExecutablePath FROM Win32_Process WHERE Name = ''OnKyou.exe''');
    for I := 0 to Processes.Count - 1 do begin
      Item := Processes.ItemIndex(I);
      if VarIsNull(Item.ExecutablePath) or VarIsEmpty(Item.ExecutablePath) then Continue;
      if CompareText(String(Item.ExecutablePath), TargetExe) <> 0 then Continue;
      Pid := Integer(Item.ProcessId);
      if Pid > 0 then begin
        if not Exec(TaskKillExe, '/F /T /PID ' + IntToStr(Pid), '', SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then begin
          try
            Item.Terminate(0);
          except
            Log('WMI Terminate skipped for PID ' + IntToStr(Pid));
          end;
        end;
      end;
    end;
  except
    Log('TerminateMatchingProcesses failed: ' + GetExceptionMessage);
  end;
end;

function StopInstalledApp: Boolean;
var TargetExe: String; I: Integer;
begin
  TargetExe := ExpandConstant('{app}\OnKyou.exe');
  if AppClosed and ExeUnlocked(TargetExe) then begin
    Result := True;
    Exit;
  end;

  if GracefulCloseMainWindow(TargetExe) then begin
    for I := 1 to 12 do begin
      Sleep(200);
      if not HasMainGuiProcess(TargetExe) then Break;
    end;
  end;

  TerminateMatchingProcesses(TargetExe);
  CleanupDaemonMeta;

  for I := 1 to 30 do begin
    if AppClosed and ExeUnlocked(TargetExe) then begin
      Sleep(120);
      Result := True;
      Exit;
    end;
    if I = 10 then begin
      TerminateMatchingProcesses(TargetExe);
      CleanupDaemonMeta;
    end;
    Sleep(200);
  end;

  Result := AppClosed and ExeUnlocked(TargetExe);
end;

function IsJsonSpace(Ch: Char): Boolean;
begin
  Result := (Ch = ' ') or (Ch = #9) or (Ch = #10) or (Ch = #13);
end;

function BackgroundSyncEnabled: Boolean;
var
  Raw: AnsiString;
  Len, I, J, SettingsPos: LongInt;
  LibFile: String;
  NextCh: Char;
begin
  Result := False;
  if not ValidData then Exit;
  LibFile := DataPath + '\library.json';
  if not PlainAncestors(LibFile) or not FileExists(LibFile) then Exit;
  if not LoadStringFromFile(LibFile, Raw) then Exit;
  Len := Length(Raw);
  if Len < 30 then Exit;

  SettingsPos := 0;
  I := Len - 10;
  while I >= 1 do begin
    if (Raw[I] = '"') and (Raw[I + 1] = 's') and (Copy(Raw, I, 10) = '"settings"') then begin
      J := I + 10;
      while (J <= Len) and IsJsonSpace(Char(Raw[J])) do J := J + 1;
      if (J <= Len) and (Raw[J] = ':') then begin
        SettingsPos := J + 1;
        Break;
      end;
    end;
    I := I - 1;
  end;
  if SettingsPos = 0 then Exit;

  I := SettingsPos;
  while I <= Len - 20 do begin
    if (Raw[I] = '"') and (Raw[I + 1] = 'b') and (Copy(Raw, I, 16) = '"backgroundSync"') then begin
      J := I + 16;
      while (J <= Len) and IsJsonSpace(Char(Raw[J])) do J := J + 1;
      if (J <= Len) and (Raw[J] = ':') then begin
        J := J + 1;
        while (J <= Len) and IsJsonSpace(Char(Raw[J])) do J := J + 1;
        if (J + 3 <= Len) and (Copy(Raw, J, 4) = 'true') then begin
          if J + 4 > Len then begin Result := True; Exit; end;
          NextCh := Char(Raw[J + 4]);
          if IsJsonSpace(NextCh) or (NextCh = ',') or (NextCh = '}') then begin
            Result := True;
            Exit;
          end;
        end;
        Exit;
      end;
    end;
    I := I + 1;
  end;
end;

function InitializeSetup: Boolean;
begin
  Result := NotDowngrade;
  if not Result then SuppressibleMsgBox('已安装的版本更新，或其版本信息无效。为保护音声库，不能覆盖安装较旧版本。', mbError, MB_OK, IDOK);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if CompareText(RemoveBackslashUnlessRoot(ExpandConstant('{app}')), ExpandConstant('{localappdata}\Programs\OnKyou')) <> 0 then begin
    Result := '安装版使用固定的当前用户目录。请移除自定义 /DIR 参数后重试。'; Exit;
  end;
  if not PlainAncestors(ExpandConstant('{app}')) then begin Result := '安装路径经过目录联接，已停止安装。'; Exit; end;
  if HasEntries(ExpandConstant('{app}')) and not InstalledMarker then begin Result := '安装目录已被其他文件占用。请先备份或移走该目录。'; Exit; end;
  if DirExists(DataPath) and not ValidData then begin Result := '数据目录缺少有效归属标记或经过目录联接。请先备份该目录，再重试。'; Exit; end;
  if not NotDowngrade then begin Result := '已安装的版本更新，不能降级覆盖。'; Exit; end;

  if not NoCloseAppsRequested then begin
    StopInstalledApp;
  end;

  if (not AppClosed) or (not ExeUnlocked(ExpandConstant('{app}\OnKyou.exe'))) then begin
    Result := '无法自动关闭正在运行的音境进程，或程序文件被其他软件占用。请手动退出音境后点击重试。';
    Exit;
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var Code: Integer; TargetExe: String;
begin
  if CurStep = ssPostInstall then begin
    TargetExe := ExpandConstant('{app}\OnKyou.exe');
    if PlainAncestors(TargetExe) and FileExists(TargetExe) and BackgroundSyncEnabled then begin
      Exec(TargetExe, '--background', '', SW_HIDE, ewNoWait, Code);
    end;
  end;
end;

function InitializeUninstall: Boolean;
begin
  UninstallLock := InvalidHandle;
  Result := (CompareText(RemoveBackslashUnlessRoot(ExpandConstant('{app}')), ExpandConstant('{localappdata}\Programs\OnKyou')) = 0)
    and PlainAncestors(ExpandConstant('{app}')) and InstalledMarker and ValidData;
  if not Result then begin
    SuppressibleMsgBox('路径或数据归属校验未通过。为避免误删，卸载已停止。请先备份数据并修复安装目录。', mbError, MB_OK, IDOK); Exit;
  end;
  if NoCloseAppsRequested then begin
    if (not AppClosed) or (not ExeUnlocked(ExpandConstant('{app}\OnKyou.exe'))) then begin
      Result := False;
      SuppressibleMsgBox('音境仍在运行，或程序文件被占用。若已开启后台同步服务，请先在「偏好设置」中关闭同步服务，再退出音境后重新卸载。', mbError, MB_OK, IDOK);
      Exit;
    end;
  end;
end;

procedure CurUninstallStepChanged(Step: TUninstallStep);
begin
  if Step = usUninstall then begin
    if not NoCloseAppsRequested then begin
      if not StopInstalledApp then
        RaiseException('无法自动结束正在运行的音境进程，请手动退出后重新卸载。');
    end;
    if FileExists(ExpandConstant('{app}\OnKyou.exe')) then begin
      { Share DELETE allows uninstall, but prevents a new app instance from starting. }
      UninstallLock := CreateFileW(ExpandConstant('{app}\OnKyou.exe'), $80000000, 4, 0, 3, 0, 0);
      if UninstallLock = InvalidHandle then
        RaiseException('音境程序文件仍被占用，请手动退出占用程序后重试卸载。');
    end;
    if not ValidData then RaiseException('数据路径发生变化，已停止清理。');
    { DelTree removes nested reparse points without traversing their targets. }
    if DirExists(DataPath) and not DelTree(DataPath, True, True, True) then begin
      SaveStringToFile(DataPath + '\.onkyou-owned', OwnedId, False);
      RaiseException('音境数据未能全部清理，请关闭占用数据的程序后重试卸载。');
    end;
  end;
  if Step = usPostUninstall then begin
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'com.onkyou.desktop');
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'electron.app.音境');
    RegDeleteValue(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'electron.app.OnKyou');
    if UninstallLock <> InvalidHandle then begin CloseHandle(UninstallLock); UninstallLock := InvalidHandle; end;
    RemoveDir(ExpandConstant('{app}'));
  end;
end;

procedure DeinitializeUninstall;
begin
  if UninstallLock <> InvalidHandle then CloseHandle(UninstallLock);
end;