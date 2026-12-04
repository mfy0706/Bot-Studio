@echo off
REM 登录 WorkBuddy 内置的 CodeBuddy CLI（只需一次）。
REM 双击运行 → 在出现的界面里输入 /login → 按提示在浏览器完成登录 → 输入 /exit 退出。
setlocal
set NODE=%USERPROFILE%\.workbuddy\binaries\node\versions\22.22.2-6\node.exe
set CLI=D:\WorkBuddy\resources\app.asar.unpacked\cli\dist\codebuddy-lite-wb.mjs
if not exist "%NODE%" set NODE=node
echo 用 %NODE% 启动 CodeBuddy CLI...
echo 进入界面后输入  /login  登录；完成后输入  /exit  退出。
"%NODE%" "%CLI%"
endlocal
