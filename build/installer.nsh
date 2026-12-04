; 自定义卸载：保留安装目录下的 data（助手、对话、知识库都在里面）
; 做法：先把 data 挪到安装目录外面 → 删掉安装目录 → 再把 data 放回去
!macro customRemoveFiles
  Push $R0
  Push $R1
  Push $R2

  StrCpy $R0 "$INSTDIR\data"
  StrCpy $R1 "$INSTDIR\..\__botstudio_data_keep__"

  IfFileExists "$R0\*.*" 0 no_data
    ; 挪到安装目录外，避免被下面的 RMDir /r 连带删掉
    RMDir /r "$R1"
    Rename "$R0" "$R1"
  no_data:

  ; 默认行为：删掉整个安装目录（此时 data 已经不在里面了）
  RMDir /r "$INSTDIR"

  IfFileExists "$R1\*.*" 0 done
    CreateDirectory "$INSTDIR"
    Rename "$R1" "$INSTDIR\data"
  done:

  Pop $R2
  Pop $R1
  Pop $R0
!macroend