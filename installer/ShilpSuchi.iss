[Setup]
AppId={{8D6E3B2A-4A51-4F91-B2C4-61A9E7D5C101}
AppName=Shilp Suchi
AppVersion=1.0.0
AppPublisher=Shilp Suchi
DefaultDirName={localappdata}\Programs\Shilp Suchi
DefaultGroupName=Shilp Suchi
AllowNoIcons=yes
PrivilegesRequired=lowest
OutputDir=..
OutputBaseFilename=ShilpSuchi-Setup
SetupIconFile=..\ui\static\app.ico
UninstallDisplayIcon={app}\ShilpSuchi.exe
Compression=lzma2/normal
SolidCompression=yes
WizardStyle=modern
DisableProgramGroupPage=yes

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "..\dist\ShilpSuchi\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Shilp Suchi"; Filename: "{app}\ShilpSuchi.exe"
Name: "{group}\Uninstall Shilp Suchi"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Shilp Suchi"; Filename: "{app}\ShilpSuchi.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\ShilpSuchi.exe"; Description: "{cm:LaunchProgram,Shilp Suchi}"; Flags: nowait postinstall skipifsilent
