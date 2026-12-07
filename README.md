# LARP 中文启动器（外壳）

给 larp（Xbox Series 兼容层）用的中文图形界面启动器。本仓库**只存放启动器源码**，不含 larp 内核、DLL、着色器缓存，也不含任何游戏文件。

## 目录结构

```
启动游戏.vbs              双击启动（完整包）
创建桌面快捷方式.vbs       可选：在桌面生成图标
使用说明.txt
launcher/
  server/main.js          本地 HTTP 服务与启动逻辑
  server/package.json
  web/index.html          界面
  web/app.js
  web/style.css
  assets/gta6.ico
  data/config.json        界面配置（本机路径已清空）
  runtime/node.exe        免安装 Node 运行库（不纳入仓库，见下文）
```

## 运行方式

**方式一：用完整包（推荐给普通用户）**

到本仓库的「发行版 / Releases」下载完整压缩包，解压后双击 `启动游戏.vbs`，无需安装 Node。

**方式二：从源码运行（开发者）**

需要本机已安装 Node.js 18+：

```bash
cd launcher
node server/main.js
```

浏览器打开终端提示的本地地址即可。图标与静态资源会自动加载。

## 和 larp 运行包的配合

本外壳需要配合完整的 larp 运行包（含 `bin\larp.exe`）使用：

- 方式一：把本包解压进 larp 运行包文件夹，让 `launcher` 与 `bin` 同级；
- 方式二：外壳单独放，首次打开后在「路径与检测」页手动选择 larp 运行包目录与游戏目录。

## 自动更新

「自动更新」页接了两个源：官方本体 `gamingwithhomie/larp`、第三方修复分支 `DelusionalWizard`。安装包统一下载到包内 `更新下载` 文件夹，不自动覆盖安装。

## 说明

- 本仓库不包含游戏文件，请自备正版游戏。
- `launcher/runtime/node.exe` 约 87MB，超过代码托管的单文件限制，因此不入库，请在发行版附件中获取。
- 问题反馈请提 Issue。