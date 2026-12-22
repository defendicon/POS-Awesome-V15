!define POS_STARTUP_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define POS_STARTUP_NAME "POS Awesome Offline Pilot"

!macro customInstall
  WriteRegStr HKCU "${POS_STARTUP_KEY}" "${POS_STARTUP_NAME}" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --pos-tray'
!macroend

!macro customUnInstall
  Push $0
  ReadRegStr $0 HKCU "${POS_STARTUP_KEY}" "${POS_STARTUP_NAME}"
  ${If} $0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --pos-tray'
    DeleteRegValue HKCU "${POS_STARTUP_KEY}" "${POS_STARTUP_NAME}"
  ${EndIf}
  Pop $0
!macroend
