# ZNote 项目规范

## 构建产物位置

- 每次打包/构建生成的 `ZNote.app`，必须放在**项目根目录**（`./ZNote.app`），不要放到桌面、`dist/` 或其他外部目录。
- **未经用户明确允许，严禁将 `ZNote.app` 复制、移动或安装到 `/Applications` 或 `~/Applications` 目录。**
- 使用 `npm run desktop:build` 构建后，若产物生成在 `src-tauri/target/<debug|release>/bundle/macos/ZNote.app`，需同步覆盖到项目根目录的 `./ZNote.app`。
- 每次更新完，记得都要打包成 app 让我测试和使用
