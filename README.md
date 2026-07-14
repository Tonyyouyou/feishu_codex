# Feishu Local

本地 ChatGPT/Codex 插件，通过官方 `lark-cli` 读写个人飞书文档、电子表格、Drive 和 Wiki。不运行自建云服务，不在不同 Mac 之间同步凭证。

安装包锁定 `@larksuite/cli@1.0.69`，并内置同版本的官方 `lark-shared`、`lark-doc`、`lark-sheets`、`lark-drive`、`lark-wiki` Skills。需要 macOS 和 Node.js 18+（含 npm）。

## 当前 Mac 安装

Clone 仓库后，在终端进入本目录并运行：

```bash
git clone https://github.com/Tonyyouyou/feishu_codex.git
cd feishu_codex
```

```bash
zsh install.command
zsh setup.command
```

完成授权后重启 ChatGPT，开启一个新任务并选择或提及 `Feishu Local`。可直接提供飞书文档、Wiki 或表格 URL。

如果 `.command` 文件保留了可执行权限，也可以在 Finder 中双击运行。

## 其他 Mac

可以在另一台 Mac 直接 clone 本仓库，或者运行 `zsh package.command` 生成 `dist/` 下的 ZIP 和 SHA-256，再通过 AirDrop 或移动硬盘传输。每台 Mac 都要分别运行 `install.command` 和 `setup.command`，创建独立的飞书应用配置并将用户凭证保存在本机 Keychain。

## 维护

```bash
zsh validate.command
zsh test.command
zsh package.command
zsh doctor.command
zsh update.command
zsh uninstall.command
```

`validate.command` 只校验本地安装包。`test.command` 使用临时目录模拟安装、诊断和卸载；两者都不访问飞书。`package.command` 生成可跨 Mac 传输的安装包。`update.command` 会显示新版本，并在确认后从官方 tag 同步 CLI 与五套 Skills。`uninstall.command` 只移除插件，不会删除 CLI 或服务端授权。

## 使用边界

纯本地插件可靠支持当前 Mac 上的 Codex 模式。Quick Chat、网页和手机无法直接调用这台 Mac 的本地 CLI。首版不操作飞书多维表格、消息、日历或邮箱。
