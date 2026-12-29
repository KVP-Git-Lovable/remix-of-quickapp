; Extra steps for the installer electron-builder generates (picked up
; automatically from the build resources folder).
;
; electron-builder keeps a copy of the installer in
; %LOCALAPPDATA%\<package name>-updater for automatic updates and never removes
; it. This application has no automatic update, so the uninstaller removes that
; copy. It is kept when the uninstaller runs as part of installing a newer
; version over an existing one.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ; The copy is always in the current user's folder, also for an all-users install.
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endif}
    RMDir /r "$LOCALAPPDATA\${APP_PACKAGE_NAME}-updater"
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endif}
  ${endif}
!macroend
