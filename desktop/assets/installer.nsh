; 自定义卸载钩子：默认保留用户数据；显式传 --clean-data 时才删除。
; 用法：Uninstall CX-VoiceWorkStation.exe /S --clean-data

!include "FileFunc.nsh"

!macro customUnInstall
  ${GetParameters} $R0
  ${GetOptions} $R0 "--clean-data" $R1
  ${IfNot} ${Errors}
    RMDir /r "$APPDATA\CX-VoiceWorkStation"
  ${EndIf}
!macroend
