# 会话任务看板（dsh-chatboard）

DeepSeek Harness（DSH）的会话看板插件。从右侧栏的「会话看板」入口打开，把当前会话按 **全部 / 进行中 / 待回复 / 待阅** 页签组织管理。

## 功能

- 按页签查看当前会话：全部、进行中、待回复、待阅
- 置顶会话、拖动排序
- 按工作区过滤、关键字搜索（搜索框带一键清除）
- 批量操作：批量已阅（待阅）、批量停止（进行中）、批量归档（全部），以及三态全选与撤销
- 所有页签均提供编辑/勾选操作
- 把会话行拖入输入框作为引用
- 面板随宽度自适应；切换会话后看板保持展开

## 安装

### 方式一：通过 Git 地址安装（推荐，便于后续更新）

在 DSH 的插件管理面板中选择「从 Git 地址安装」，填入仓库地址：

```
https://github.com/Sunqg52/dsh-chatboard
```

公开仓库无需任何凭据即可克隆。安装完成后即可在插件列表中启用。

**为了后续能直接用 DSH 的「更新」功能，推荐用带 commit 锁定的地址。**先获取最新提交哈希：

```bash
git ls-remote https://github.com/Sunqg52/dsh-chatboard.git HEAD
```

把输出的 40 位哈希拼到地址后（本仓库为单包，无需 `path:`）：

```
https://github.com/Sunqg52/dsh-chatboard#<上一步得到的40位哈希>
```

> 用裸地址（不带哈希）安装也能正常使用，但 DSH 不会把它标记为「可更新」，后续只能卸载重装。

> 若这台机器访问 github.com 的 HTTPS 被网络环境阻断，可改用 SSH 地址 `git@github.com:Sunqg52/dsh-chatboard.git`（需先在本机 GitHub 账号添加 SSH 公钥），后面同样可追加 `#<40位提交哈希>`。

### 方式二：本地目录安装

把本仓库克隆到本地后，在插件管理面板中选择「从本地目录安装」，指向仓库根目录即可。

## 更新

DSH **不会自动检测** Git 仓库的新提交（Git 仓库不发布版本列表）。更新是手动的：

1. 在本机执行 `git ls-remote https://github.com/Sunqg52/dsh-chatboard.git HEAD` 获取最新提交哈希；
2. 若安装时使用了 commit 锁定地址，在插件管理面板对该插件执行「更新」，并在目标地址中填入新的 `https://github.com/Sunqg52/dsh-chatboard#<新的40位哈希>`；
3. 更新完成后重启 DSH 以加载新的前端模块。

> 前提：安装时必须用带完整 40 位 commit 的地址，插件才会被标记为「可更新」；裸地址安装的插件需先卸载，再用锁定地址重新安装。

## 开发

本插件是一个 Host + Client 混合 bundle：

- `index.js`：Host 侧插件入口
- `client.js`：右侧栏 Web UI（注入 DSH 客户端）
- `cordis.patch.yml`：Loader 插件注册
- `locale/*.json`：中英文元数据与文案
- `docs/DETAIL.md`：插件详情页
- `icon.svg`、`docs/preview.svg`：图标与预览图

改动前端 `client.js` 后需要刷新界面或重启 DSH 才能加载新模块。
