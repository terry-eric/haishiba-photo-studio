[Setup]
AppId={{8D4E634A-191D-48CC-A03A-E586F90ABB4D}
AppName=灰柴照片工作室
AppVersion={#AppVersion}
AppPublisher=Haishiba Photo Studio
AppPublisherURL=https://github.com/terry-eric/haishiba-photo-studio
DefaultDirName={localappdata}\Programs\HaishibaPhotoStudio
DefaultGroupName=灰柴照片工作室
DisableProgramGroupPage=yes
UsePreviousTasks=no
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir={#OutputDir}
OutputBaseFilename=HaishibaPhotoStudio-{#AppVersion}-win-x64-setup
Compression=lzma2/fast
SolidCompression=yes
UninstallDisplayIcon={app}\HaishibaPhotoStudio.exe
CloseApplications=no
SetupMutex=HaishibaPhotoStudioInstaller
WizardStyle=modern

[Tasks]
Name: researchsky; Description: "SegFormer AI 選天空（限非商業研究或評估）"; GroupDescription: "選裝的研究功能。其他用途請取消下方勾選。"

[Files]
Source: "{#Payload}\*"; DestDir: "{app}"; Excludes: "\work\qingtone-ai\node_modules\onnxruntime-node\bin\napi-v6\darwin,\work\qingtone-ai\node_modules\onnxruntime-node\bin\napi-v6\linux,\work\qingtone-ai\node_modules\onnxruntime-node\bin\napi-v6\win32\arm64"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#ResearchSkyFile}"; DestDir: "{app}\work\qingtone-ai"; DestName: "segformer-research.onnx"; Flags: ignoreversion; Tasks: researchsky

[InstallDelete]
Type: files; Name: "{app}\work\qingtone-ai\segformer-research.onnx"; Check: not WizardIsTaskSelected('researchsky')

[Icons]
Name: "{group}\灰柴照片工作室"; Filename: "{app}\HaishibaPhotoStudio.exe"
Name: "{group}\第三方授權"; Filename: "{app}\第三方授權.txt"

[Run]
Filename: "{app}\HaishibaPhotoStudio.exe"; Description: "開啟灰柴照片工作室"; Flags: postinstall nowait skipifsilent

[UninstallRun]
Filename: "{app}\HaishibaPhotoStudio.exe"; Parameters: "--stop"; Flags: runhidden waituntilterminated; RunOnceId: "StopStudio"

[Code]
function HasVisualCppRuntime: Boolean;
var
  Key: String;
  Installed, Major, Minor, Build: Cardinal;
begin
  Key := 'SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64';
  Result :=
    RegQueryDWordValue(HKLM64, Key, 'Installed', Installed) and (Installed = 1) and
    RegQueryDWordValue(HKLM64, Key, 'Major', Major) and
    RegQueryDWordValue(HKLM64, Key, 'Minor', Minor) and
    RegQueryDWordValue(HKLM64, Key, 'Bld', Build) and
    ((Major > 14) or ((Major = 14) and ((Minor > 51) or ((Minor = 51) and (Build >= 36247)))));
end;

const
  RuntimeName = 'vc_redist.x64.exe';
  RuntimeUrl = 'https://download.visualstudio.microsoft.com/download/pr/78d061c5-9ef3-42ab-98ed-3309d1095dc4/9C02C9ED120F671B900E6B9471D890E3B2414117A7E53F4AE2E855466FA2B7C9/VC_redist.x64.exe';
  RuntimeHash = '9C02C9ED120F671B900E6B9471D890E3B2414117A7E53F4AE2E855466FA2B7C9';

function InstallVisualCppRuntime(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  Result := '';
  if HasVisualCppRuntime then
    Exit;

  try
    DownloadTemporaryFile(RuntimeUrl, RuntimeName, RuntimeHash, nil);
  except
    Log(GetExceptionMessage);
    Result := '無法從 Microsoft 下載 Visual C++ 執行環境。請確認網路後重試，或先從 Microsoft 官網安裝 x64 版本。';
    Exit;
  end;
  if not ShellExec('runas', ExpandConstant('{tmp}\' + RuntimeName), '/install /passive /norestart',
      '', SW_SHOWNORMAL, ewWaitUntilTerminated, ResultCode) then
  begin
    Result := '無法啟動 Microsoft Visual C++ 安裝程式。請允許系統管理員授權後重試。';
    Exit;
  end;
  if (ResultCode = 3010) or (ResultCode = 1641) then
  begin
    NeedsRestart := True;
    Result := '請重新啟動 Windows，再執行工作室安裝程式。';
  end
  else if not HasVisualCppRuntime then
    Result := Format('Microsoft Visual C++ 安裝失敗（代碼 %d）。請先從 Microsoft 官網安裝 x64 版本。', [ResultCode]);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  LauncherPath: String;
  ResultCode: Integer;
begin
  Result := InstallVisualCppRuntime(NeedsRestart);
  if Result <> '' then
    Exit;
  LauncherPath := ExpandConstant('{app}\HaishibaPhotoStudio.exe');
  if FileExists(LauncherPath) then
    if (not Exec(LauncherPath, '--stop', '', SW_HIDE, ewWaitUntilTerminated, ResultCode)) or (ResultCode <> 0) then
      Result := '請先結束工作室，再繼續安裝。';
end;
