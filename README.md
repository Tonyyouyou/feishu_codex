# Feishu Local

本地插件，同时支持 ChatGPT/Codex 与 Claude Code，通过官方 `lark-cli` 读写个人飞书文档、电子表格、Drive 和 Wiki。不运行自建云服务，不在不同 Mac 之间同步凭证。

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

`install.command` 一次完成两侧安装：安装锁定版本的 `lark-cli`，把插件复制到 `~/plugins/feishu-local`，注册到 Codex 个人 marketplace，并在找到 `claude` CLI 时注册到 Claude Code。结束时会分别显示 Codex 与 Claude Code 的注册结果。`setup.command` 完成的飞书授权保存在本机 Keychain，两侧共用，无需分别授权。

完成授权后重启 ChatGPT，开启一个新任务并选择或提及 `Feishu Local`；Claude Code 中开启新会话即可使用。可直接提供飞书文档、Wiki 或表格 URL。

如果 `.command` 文件保留了可执行权限，也可以在 Finder 中双击运行。

## Claude Code

- 适用范围：本机 macOS 上的 Claude Code，包括 CLI 和桌面应用的 Code 标签页。claude.ai 网页、手机和其他机器上的会话无法调用这台 Mac 的本地 CLI，不在支持范围内。
- 前置条件：Node.js 18+ 与 npm。`install.command` 会执行 `npm i -g @larksuite/cli@1.0.69`；Claude Code 自身需要单独安装。
- 安装：`install.command` 通过 `claude` CLI 添加一个以 `~/plugins/feishu-local` 为源的本地 marketplace（名为 `feishu-local`），并以 user 范围安装 `feishu-local@feishu-local`。Skills 以 `feishu-local:feishu-office`、`feishu-local:lark-doc` 等名称出现。安装后删除或移动 clone 目录不影响使用。Claude Code 会把插件复制到自己的缓存（`~/.claude/plugins/cache/feishu-local/`），每个版本一个目录。桌面应用 Code 标签页的会话从这份缓存加载 Skills（CLI 会话直接读取安装副本），而缓存只在版本号变化时刷新；因此安装器把安装副本中 Claude 清单的版本写成 `0.1.0+claude.<内容哈希>`（仓库内的清单保持不变），内容一变版本就变。
- 找不到 `claude` CLI 时（例如只安装了桌面应用），安装器会跳过这一步，并按 Claude 当前的安装记录打印手动命令，照着依次运行即可。`install.command` 打印的是下面三条：`install` 在没有安装记录时创建记录，已停用时重新启用；`update` 把新的内容哈希版本刷新进 Claude 的缓存。只运行前两条的话，已有安装的缓存不会更新。

  ```bash
  claude plugin marketplace add ~/plugins/feishu-local --scope user
  ```

  ```bash
  claude plugin install feishu-local@feishu-local --scope user
  ```

  ```bash
  claude plugin update feishu-local@feishu-local --scope user
  ```

  `update.command` 在 Claude 已记录 user 范围的安装时只打印 `marketplace add` 与 `update`，已停用的插件保持停用；没有安装记录时才打印 `install`。也可以在 Claude Code 终端会话中运行 `/plugin marketplace add <你的 HOME>/plugins/feishu-local` 与 `/plugin install feishu-local@feishu-local`；已安装时，在 `/plugin` 的 Installed 标签页选中 feishu-local，选择 Update now。
- 授权：在仓库目录运行 `zsh setup.command`；也可以在 Claude 中让 `feishu-local:lark-shared` 按分步登录流程完成授权。
- 重载：修改仓库内容后，重新运行 `install.command`（或 `update.command`）：安装器刷新安装副本和内容哈希版本，并执行 `claude plugin update` 刷新缓存。之后在 Code 标签页中开启新会话；已经开着的 Code 标签页会话会一直使用启动时的缓存目录，运行 `/reload-plugins` 也不会切换（Claude Code 2.1.280 实测）。CLI 会话可以运行 `/reload-plugins` 或开启新会话。不要直接改 `~/plugins/feishu-local`，那样版本不变，Code 标签页读取的缓存不会刷新。另行以 project 范围安装的 `feishu-local@feishu-local` 不会随之更新，安装器会提示在对应项目目录中运行 `claude plugin update feishu-local@feishu-local --scope project`。Claude 记录或缓存的版本落后于安装副本时，`doctor.command` 会给出提示。
- 卸载：`uninstall.command` 会同时移除 Codex 注册和本安装器注册的 Claude 插件与 marketplace，不影响其他 Claude 插件。如果 `feishu-local` marketplace 仍被其他项目范围的安装或其他插件使用，或者 Claude 状态无法确认，卸载会保留该 marketplace 和 `~/plugins/feishu-local`，并说明原因；处理完剩余注册后再次运行即可删除。删除 `~/plugins/feishu-local` 之前，卸载还会读取 Claude 记录的每个 marketplace 的清单，按 Claude 的规则找出每个插件实际加载的目录：以 `./` 开头的路径从 marketplace 根目录解析，只有不带 `/` 的名字才解析到 `metadata.pluginRoot` 下；路径上的符号链接逐段解析。只要解析途中经过这个目录，就保留它；这包括从外部链接进来的路径，以及经过这个目录内指向外部的链接的路径。本地插件目录里的内容也要检查：插件目录本身包含这个目录，或者目录树中任何一处符号链接（包括单个文件的链接）经过它，都算在用；检查会沿着链接进入它指向的目录，跳过 `.git`。内容超过 20000 项或有部分无法读取时，算作“无法确认”。`command` 来源的插件要运行命令才知道目录，卸载不会运行它；这类插件、Claude 无法解析的写法、成环或无法读取的链接，以及无法读取的本地清单，都算作“无法确认”，同样保留目录，并列出对应的插件。github、url、git-subdir、npm 和 archive 来源由 Claude 下载到自己的缓存，不影响删除。找不到 `claude` CLI 时，卸载从 Claude 的 `known_marketplaces.json` 读取 marketplace 并做同样的判断。这份记录位于 Claude 的插件目录：默认是 `~/.claude/plugins`，设置了 `CLAUDE_CODE_PLUGIN_CACHE_DIR` 时是该变量指定的目录，`~` 展开为主目录；否则是 `CLAUDE_CONFIG_DIR` 下的 `plugins`（这个变量按原样使用，`~` 不展开）。这两个变量是相对路径时，每个 Claude 进程按自己的工作目录解析，一个目录下的记录说明不了其他目录，所以无论有没有 `claude` CLI，卸载都保留 `~/plugins/feishu-local`，并提示把该变量设为原配置位置的绝对路径后重新运行。只有确认记录文件不存在时才视为没有记录；目录没有访问权限、内容损坏等读取失败，同样按“无法确认”保留。只要仍有记录在使用该目录，就保留全部注册和目录，并提示在 `claude` 可用后重新运行 `uninstall.command`，由安装器再次检查，而不是让你手动移除 marketplace。
- Python 依赖：`lark-doc` 的字数统计脚本需要 `python3`；`lark-sheets` 的 DataFrame helper（`scripts/sheets_df.py`）另需 pandas，属于可选依赖，未安装时使用纯 JSON 方式读写表格。
- 重名 Skill：如果曾通过 `npx skills` 等方式把官方 lark Skills 全局安装到 `~/.claude/skills`，Claude 会同时看到 `lark-doc` 与 `feishu-local:lark-doc` 等同名 Skill，全局那份不带本插件的本地策略。建议移除全局副本，或明确使用 `feishu-local:` 前缀的 Skill。
- 已验证版本：Claude Code 2.1.281（CLI，由 `test.command` 在隔离配置中自动测试），以及桌面应用内置的 Claude Code 2.1.280（Code 标签页使用的引擎）。Code 标签页的验证在真实会话中进行：六个 Skills 可见，从 Claude 缓存副本加载，重新安装后新开的会话读到新内容；本地策略场景另用该内置引擎以命令行方式运行验证，不等同于 Code 标签页会话。

本插件的所有 Skills 共用一份本地策略 `plugins/feishu-local/skills/feishu-office/references/local-policy.md`：个人资源使用 `--as user`；删除、覆盖、回滚、权限与成员变更等操作前必须先得到用户确认；不运行 `lark-cli update`；只申请最小授权范围。直接调用某个 `lark-*` Skill 时也会先读到这份策略。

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

`validate.command` 校验插件结构、两份 Claude 清单与 Codex 清单的一致性、本地兼容补丁，以及 Skills 内的相对链接。`test.command` 在临时目录中模拟安装、更新、诊断和卸载，并在本机有 `claude` CLI 时用隔离的配置目录验证 Claude Code 注册；两者都不访问飞书，也不修改你的 Claude 或 Codex 配置。`package.command` 生成可跨 Mac 传输的安装包（不含 `.git`、`dist` 与 `.humanize`）。`doctor.command` 检查插件结构、CLI 版本、飞书授权，以及 Codex 与 Claude Code 的注册状态。

维护分三类：

1. Claude 插件重载：只改了 Skill 文本或策略时，运行 `install.command` 刷新 `~/plugins/feishu-local` 与 Claude 的插件缓存，再开启新的 Claude Code 会话（Code 标签页必须新开会话；CLI 也可运行 `/reload-plugins`）。
2. lark-cli 与上游 Skills 同步：`update.command` 会显示新版本，确认后从官方 tag 下载 Skills，在临时目录中规范化、重新应用本地兼容补丁并校验，全部通过后才把五套 Skills、第三方许可声明和 `upstream.lock.json` 一起写入；写入中途失败会恢复旧内容，并且不会继续安装 CLI 或注册插件。上游措辞变化导致补丁无法应用时，更新会中止且不改动现有文件，需要先调整 `plugins/feishu-local/scripts/overlay.mjs`。修改补丁表后，运行 `node plugins/feishu-local/scripts/manager.mjs overlay` 把补丁应用到当前 Skills。
3. Codex 安装维护：即使没有新的上游版本，`update.command` 也会安装锁定版 CLI、改写 Codex 清单的版本构建元数据、重新复制安装副本、注册 Codex 插件并刷新 Claude 插件注册。`setup.command` 结束时会运行 `doctor`。`uninstall.command` 同时移除 Codex 与 Claude Code 两侧的注册，不会删除 CLI 或服务端授权。

## 使用边界

纯本地插件支持当前 Mac 上的 Codex 模式，以及本机 Claude Code 的 CLI 和桌面应用 Code 标签页。Quick Chat、网页和手机无法直接调用这台 Mac 的本地 CLI。首版不操作飞书多维表格记录、消息、日历或邮箱，也不编辑已有画板。
