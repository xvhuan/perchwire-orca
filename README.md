# 栖线 · Perchwire for Orca

把自己提交的 GitHub PR 和 Issue 交给 Orca Bot 跟踪。每个条目一个会话，后续评论、评审、检查失败和合并状态都回到原会话。

**GitHub updates in Orca, one Bot chat per PR or issue.** [English guide](README.en.md)

![Orca 浅色侧栏中的栖线接收设置与最近动态，使用演示数据](assets/orca.png)

## 安装

在 Orca 1.4.328 或更高版本中打开插件设置，选择从 Git 仓库安装，填写 `https://github.com/xvhuan/perchwire-orca`。也可以从终端安装：

```sh
orca plugin install xvhuan/perchwire-orca@v0.1.0
```

Linux 使用 `orca-ide`。检查 Orca 显示的权限，按提示确认安装。栖线内置监听器，无需再启动独立的 [Perchwire](https://github.com/xvhuan/perchwire) 服务。

## 连接

1. 在运行 Orca 的电脑安装 [GitHub CLI](https://cli.github.com/)，运行 `gh auth login` 登录 github.com。在 Orca 的 Bots 中创建或启用一个 Bot。
2. 在 Orca 中打开一个普通本地目录作为收件箱，空目录即可。打开右侧的 Perchwire 面板。
3. 在「接收设置」里选 Bot，填写该目录的绝对路径，点「保存并监听」。首次扫描建立基线，不补发旧评论。以后每两分钟检查一次。重启 Orca 后打开一次面板以启动监听器。

| 侧栏 | 用途 |
| --- | --- |
| 翠鸟、账号、监听状态 | 核对本机 GitHub 身份和监听进度 |
| 接收 Bot、Orca 收件箱 | 指定接收方和本地工作区，不需要克隆目标仓库 |
| 保存并监听、暂停监听、刷新 | 启动或暂停投递，重新读取账号和 Bot 列表 |
| 最近动态、上次检查、立即检查 | 查看最近 30 条投递和时间，手动触发检查 |

## 数据和权限

- 插件使用 Orca 原生面板与具有本机用户权限的 Node 工作进程，调用本机 `gh` 和 Orca CLI。只跟踪当前账号在公开仓库发起的开放条目；不向 GitHub 发布评论、推送代码或提交审批。
- 交给 Bot 的是仓库、编号、链接、事件类型、时间和相关账号等元数据，不含标题或评论正文。Bot 按你在 Orca 中配置的智能体和权限运行，可能产生模型费用。
- 设置与最近动态保存在插件存储中；去重和会话记录存放在 Orca 配置目录下的 `.perchwire-orca`（没有配置路径时使用主目录）。切换账号、Bot 或目录会使用独立记录。
- 暂停不会撤回已提交的消息。如果回执不明确，插件会停止重发该条目。先核对 Bot 会话，再用 `orca plugin logs xvhuan.perchwire` 查看错误。

## 开发

插件源码由 Orca 直接加载。运行 `orca plugin types .`、`pnpm install --frozen-lockfile`、`pnpm typecheck`、`orca plugin test .` 和 `orca plugin check .`。从干净的 Git 标签安装，不打包本机依赖。监听核心改编自 [Perchwire v0.1.0](https://github.com/xvhuan/perchwire/tree/v0.1.0)。

代码采用 [MIT](LICENSE) 许可。图标和品牌标志另见[品牌素材条款](BRAND.md)。
