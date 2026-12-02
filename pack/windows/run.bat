@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ============================================
echo   tvbox-src Windows 免安装版 v1.0.0
echo ============================================
echo.

echo [1/3] 检查运行环境...
if not exist "node\node.exe" (
    echo     错误: 找不到 node\node.exe，包可能不完整，请重新下载
    pause
    exit /b 1
)
if not exist "daily.mjs" (
    echo     错误: 找不到 daily.mjs，包可能不完整，请重新下载
    pause
    exit /b 1
)
if not exist "runtime.json" (
    echo     runtime.json 不存在，尝试从 runtime.windows.json 生成...
    copy /y "runtime.windows.json" "runtime.json" >nul
)
if not exist "runtime.json" (
    echo     错误: runtime.json 缺失且无法生成，包可能不完整，请重新下载
    pause
    exit /b 1
)
echo     OK：node / daily.mjs / runtime.json 就绪

echo.
echo [2/3] 开始抓取源并测速（通常 5-10 分钟，取决于网络，请耐心等待）...
echo.
node\node.exe daily.mjs --config runtime.json
set EXITCODE=%ERRORLEVEL%
echo.
if not "%EXITCODE%"=="0" (
    echo [3/3] 运行失败（退出码 %EXITCODE%），上方日志有错误详情，可关闭窗口后重试
    pause
    exit /b %EXITCODE%
)
echo [3/3] 完成！产物位置：
echo     config.json : %CD%\out\latest\config.json   （FongMi 订阅用这个）
echo     报告        : %CD%\out\latest\report.md     （测速与热片明细）
echo     历史目录    : %CD%\out\ 下按日期时间命名的子目录
echo.
echo 把 config.json 的完整路径填进 FongMi 的配置地址即可。
pause
endlocal
