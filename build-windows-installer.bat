@echo off
chcp 65001 >nul
title 电商售后举证资料整理器 V0.2.2 - Windows 安装包 (.exe) 一键打包脚本

echo ============================================================================
echo   电商售后举证资料整理器 V0.2.2（纯本地离线版）
echo   Windows 桌面安装包 (Tauri v2 + NSIS .exe) 本地一键构建工具
echo ============================================================================
echo.

where node >nul 2>nul
if %errorlevel% neq 0 (
    echo [错误] 未检测到 Node.js 环境！
    echo 请先前往 https://nodejs.org/ 下载并安装 Node.js 20 或 22 LTS 版本。
    pause
    exit /b 1
)

where cargo >nul 2>nul
if %errorlevel% neq 0 (
    echo [错误] 未检测到 Rust (cargo) 编译环境！
    echo 请先前往 https://rustup.rs/ 下载并安装 rustup-init.exe，并确保已安装 C++ Build Tools。
    pause
    exit /b 1
)

echo [1/4] 正在检测 Node.js 与 Rust 版本...
node -v
cargo -V
echo.

echo [2/4] 正在使用 npm ci 严格按照 package-lock.json 安装依赖并生成桌面图标资源...
if exist "package-lock.json" (
    call npm ci
) else (
    call npm install
)
if %errorlevel% neq 0 (
    echo [错误] npm ci 依赖安装失败！
    pause
    exit /b 1
)
call node scripts/generate-pwa-icons.mjs
if %errorlevel% neq 0 (
    echo [错误] 图标生成失败！
    pause
    exit /b 1
)
echo.

echo [3/4] 正在运行 15 组全量单元测试、TypeScript 静态类型检查与前端构建...
call npm test
if %errorlevel% neq 0 (
    echo [错误] 单元测试未通过，已中止打包！
    pause
    exit /b 1
)
call npm run lint
if %errorlevel% neq 0 (
    echo [错误] TypeScript 类型检查未通过，已中止打包！
    pause
    exit /b 1
)
call npm run build
if %errorlevel% neq 0 (
    echo [错误] 前端生产构建未通过，已中止打包！
    pause
    exit /b 1
)
echo.

echo [4/4] 正在生成 Cargo.lock 并调用 Tauri v2 构建 Windows NSIS 安装包 (.exe)...
call cargo generate-lockfile --manifest-path src-tauri/Cargo.toml
call npx tauri build --bundles nsis
if %errorlevel% neq 0 (
    echo [错误] Tauri NSIS 安装包构建失败！
    pause
    exit /b 1
)

echo.
echo ============================================================================
echo [构建成功] Windows 安装包 (.exe) 已生成于：
echo   src-tauri\target\release\bundle\nsis\
echo ============================================================================
if exist "src-tauri\target\release\bundle\nsis" (
    explorer "src-tauri\target\release\bundle\nsis"
)
pause
