@echo off
REM 登录千问办公内置的 Qoder CLI（只需一次）。双击运行，按提示在浏览器完成登录。
setlocal
set QE=E:\QwenWorkCN\2.3.4-26113001\resources\bin\qoderclicn.exe
if not exist "%QE%" (
  echo 没找到 %QE%
  echo 请到千问办公安装目录找 resources\bin\qoderclicn.exe，或设置环境变量 BOT_QWENWORK_CLI 指向它。
  pause
  exit /b 1
)
"%QE%" login
echo.
echo 登录完成。可以关闭此窗口。
pause
endlocal
