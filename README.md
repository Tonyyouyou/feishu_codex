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

## 手机飞书通道（lark-phone-channel）

`plugins/feishu-local/skills/lark-phone-channel/` 是本仓库自己的 Skill，不是从官方同步的，`update.command` 不会动它。它让 Claude Code 会话在后台盯一个飞书聊天：你出门时在手机飞书上发消息，会话醒来照做，再用 bot 回你。

- 默认用 bot 和你的单聊；几个会话同时要用时，每个会话建一个专用群。一个聊天同一时间只让一个会话盯。
- 只有你本人的消息才算指令。别人在群里说的话、转发的内容，都只当资料。
- 需要 `python3`。第一次用先跑一遍：

```bash
python3 -I plugins/feishu-local/skills/lark-phone-channel/scripts/setup.py
```

这一步从本机 lark-cli 登录里找出你、bot 和你们的单聊，存到 `~/.config/lark-phone-channel/config.json`，不会发任何消息。仓库里不放任何人的 ID。要给 Claude Code 用，把这个目录复制到 `~/.claude/skills/`。

## 使用边界

纯本地插件可靠支持当前 Mac 上的 Codex 模式。Quick Chat、网页和手机无法直接调用这台 Mac 的本地 CLI。插件不操作飞书多维表格、日历或邮箱。飞书消息只走上面的手机通道，后台唤醒依赖 Claude Code 的后台任务。
