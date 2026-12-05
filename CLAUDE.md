# 项目约定：构建/清理与便携版数据（readest-local）

## 构建缓存清理规则

**可安全删除**（均为可重建的构建产物）：
- `target/` — Rust/Cargo 编译产物
- `apps/readest-app/.next/` — Next.js 构建缓存
- `apps/readest-app/out/` — 静态导出

**切勿随缓存删除**：
- `apps/readest-app/release/` — **便携版成品目录**。其下 `release/readest-local/` 的 exe **同目录**存放 `settings.json` 与 `Readest/` 子目录，这些是**用户数据**（书库、字体、主题、布局），删除 = 不可逆丢数据。便携版数据与安装版数据（`%APPDATA%\com.local.readest\Readest`）相互独立，删除 release/ 不影响安装版。

## 操作约束

- 清理前先用 `du -sh` 逐一确认目标内容；对任何可能含用户数据/成品产物的目录，先向用户确认且不直接 `rm -rf`。
- 便携版重建：运行根目录 `打包便携版.bat`（先 `pnpm tauri build --no-bundle` 编译，再组装到 release/readest-local/）。
- 2026-08-23 教训：因把 release/ 当纯缓存误删，可能连带便携版 exe 同目录用户数据。

## Windows 与 Android 同时出包

以下命令在仓库根目录用 PowerShell 执行。当前平板为 `arm64-v8a`，安装的是 `com.local.readest` 调试签名版。更换设备时先用 `adb devices -l`、`adb -s <设备> shell getprop ro.product.cpu.abi` 和 `dumpsys package` 确认目标。

1. 先编译两端共用的阅读界面。命令成功且本次 `apps/readest-app/out/library.html` 已生成后，再执行后续步骤。前端或构建环境有变化时重新执行这一步。

   ```powershell
   pnpm --filter readest-local build
   ```

2. 构建 Windows 正式版，再组装到原便携目录。常规环境使用 Visual Studio C++ 工具链。在当前机器缺少 MSVC 链接器时，先在新终端执行 `. ./docs/reports/paired-build-gnu.local.ps1 Windows`，使用已验证的本机 GNU 工具链。关闭正在使用的便携版并等它正常退出后再组装。

   ```powershell
   $cfg = (Resolve-Path 'apps/readest-app/src-tauri/tauri.prebuilt-frontend.json').Path
   pnpm tauri build --no-bundle --config $cfg
   # 上一条成功后执行
   ./apps/readest-app/scripts/build-portable.ps1 -ExeName readest-local.exe
   ```

   校验 `target/release/readest-local.exe` 和 `apps/readest-app/release/readest-local/readest-local.exe` 的 SHA-256 相同。从便携目录启动，确认 `settings.json` 和 `Readest/` 仍在原处。

3. 在新的 PowerShell 中构建平板包。需要 JDK、Android SDK、NDK 以及当前 Rust 工具链的 `aarch64-linux-android` 目标。本机使用 GNU 时，先执行 `. ./docs/reports/paired-build-gnu.local.ps1 Android`。该本地脚本记录实际工具位置，按仓库约定不推送。两端的 `--config` 只复用第 1 步的前端输出。

   ```powershell
   $cfg = (Resolve-Path 'apps/readest-app/src-tauri/tauri.prebuilt-frontend.json').Path
   pnpm tauri android build --target aarch64 --apk --debug --config $cfg
   ```

4. 取本次构建输出的 APK。用 Android SDK 的 `apksigner verify --print-certs` 检查签名，确认与已安装应用一致。把下面的 `<设备>` 换成 `adb devices -l` 列出的目标。覆盖安装返回 `Success` 后启动应用并核对。

   ```powershell
   $tablet = '<设备>'
   $apk = 'apps/readest-app/src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk'
   adb -s $tablet install -r $apk
   adb -s $tablet shell am start -W -n com.local.readest/.MainActivity
   adb -s $tablet shell pidof com.local.readest
   $baseApk = (adb -s $tablet shell pm path com.local.readest | Where-Object { $_ -match 'base\.apk$' } | Select-Object -First 1) -replace '^package:', ''
   adb -s $tablet shell sha256sum $baseApk
   Get-FileHash -Algorithm SHA256 $apk
   ```

   两个摘要应一致，即使版本号未变，也能确认平板运行的是这次下发的包。签名冲突时保留原安装和用户数据，改用匹配的签名重建。

## 相关约定

推送范围与脱敏（文档默认不入库、推送前先脱敏、检查器的挂载点）见仓库根 `AGENTS.md`；git 机制见 `docs/git-setup.md`。
