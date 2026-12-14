# Local Creative Canvas Web

[English](README.en.md) · [下载离线排版演示](https://github.com/yvain57-afk/local-creative-canvas-web/releases/download/layout-demo-v1/Canvas-Layout.html) · [反馈问题](https://github.com/yvain57-afk/local-creative-canvas-web/issues/new?template=bug.md)

## 先用 11 张海报试试

下载上面的网页文件，用浏览器打开。点「插入便签」，再点「完成排版」。五张暮色海报会给便签让出位置，六张晨光海报另起一行。演示只在本机画图，不需要安装、登录或密钥。完整应用的图片生成需自备密钥，可能产生费用。

![两组海报自动分行，第一行有一张便签占位](examples/layout/preview.svg)

[查看排版示例源码](examples/layout) · [项目来源与第三方许可](NOTICE.md)

## 完整应用

一个本地优先的无限画布：用一段自然语言描述系列图片，理解分期和画面顺序，逐张生成并放入画布。每位使用者配置自己的 OpenAI API Key，作品留在自己的电脑。

这是当前本机网页版的源码快照，同时保留可选的 Codex 原生插件。应用当前使用 Vite 本机开发服务器，不是已经完成登录、用户隔离和公网加固的多人 SaaS。

## 功能

- 自然语言理解一整组创作要求，支持共同风格、参考图和多期连续创作。
- 每完成一张就保存并加入画布。5张一期排一行5张，6张一期排一行6张。
- 停止后续、刷新恢复、服务重启后继续未完成项；已完成图片不重复生成，结果不明的请求暂停核对。
- 上传图片作参考、识别图片、基于原图修改并保留原件。
- 独立页面、重命名、草稿保留、自动排列、吸附标线、原图多选ZIP下载。
- 页面与原图保存在指定作品目录，API Key 在 macOS 钥匙串保存，服务重启后读取。

## macOS 快速开始

建议 Node.js 22（至少22.12）、npm、Git。macOS 钥匙串辅助程序还需要可用的 Swift 编译工具，可先检查 `xcode-select -p` 与 `swiftc --version`。没有这些工具时由使用者完成系统安装。

```sh
git clone https://github.com/yvain57-afk/local-creative-canvas-web.git
cd local-creative-canvas-web
npm ci --no-audit --no-fund
mkdir -p "$HOME/Code/local-creative-workspace"
node scripts/open-web.mjs "$HOME/Code/local-creative-workspace"
```

默认网页为 [http://127.0.0.1:43218/](http://127.0.0.1:43218/)。源码建议放在 `$HOME/Code/local-creative-canvas-web`；作品目录必须在源码目录之外。重复执行打开命令会复用同一项目的本机服务，避免串到另一个画布。

首次打开后，在底部“设置”中自行输入有相应模型访问权限和可用额度的 API Key。不要把 Key 发到 GitHub、聊天、issue、截图或 `VITE_*` 环境变量中。没有 Key 也能先使用画布，付费生成需要完成连接。

当前图片接口使用 `gpt-image-2.5-sunburst`，文字/图片要求理解使用 `gpt-6-luna`。是否可用取决于使用者自己的API组织、额度、模型权限及受支持地区，不包含免费额度承诺。不会通过第三方中转收集Key。

服务是用户启动的本机应用；关闭启动终端不会关闭独立服务。电脑重启后重新执行打开命令。没有安装开机启动、定时任务或自动重试付费请求的守护程序。

## 一段话提交系列

> 做一个小怪兽学高尔夫的连续系列。第一期五张讲准备，从发现紧张、检查装备，到呼吸放松、热身，最后走上发球台。第二期六张讲练习，从犯错、观察原因、逐步调整、再次尝试，到一点进步和结尾小结。保持同一角色和温暖铅笔素描风格，每张竖版3:4，按顺序逐张生成。

不需要逐条编号。底部“本轮分组清单”可查看分组数量、逐张要求与状态。下一轮可以说“继续这个风格，再做一期6张讲果岭阅读”。当前整段输入上限约32000字符。重启后点击“继续未完成项”；API结果不明时先核对，不能把超时当成没有扣费。

## 数据与隐私

- `作品目录/canvas/pages/`：页面记录与本地图片。
- `作品目录/canvas/web-image-jobs/`：原始PNG、任务记录和已落盘结果。
- `作品目录/canvas/creative-sessions/`：原始要求、分组清单、逐张进度。
- `作品目录/canvas/reference-analysis/`：参考图识别缓存。
- macOS系统钥匙串：API Key。与Git仓库、页面数据分开，不迁移发布者的凭证。

仓库不包含发布者的画布、参考图、API Key、钥匙串、`.env`、运行日志或旧私有Git历史。执行 `npm run audit:source` 可进行脱敏报告的源码检查；它是启发式检查，不能替代人工审阅。不要直接把整个个人工程目录推到GitHub。

用户提交生成或识图后，相关文字和必要参考像素会发送到OpenAI推理；项目文件本身不自动上传到其它存储平台。不是多人实时协作或跨设备自动同步产品。

## 安装交给 Codex

[Mac mini 完整部署提示词](docs/MAC_MINI_CODEX_PROMPT.md)可直接交给另一台Mac上的Codex。先使用全新本机作品目录，个人作品如需迁移应另做私下备份，不通过公开仓库传输。

## 开发与验证

```sh
npm run audit:source
npm run build:widget
npm test
npm run check
npm run check:runtime
npm run build
```

`npm run quality` 包含原生widget构建、单元与集成测试、元数据检查和MCP探针。测试用本地夹具，不需要真实API Key，也不会批量调用付费生图。

隔离网页夹具使用临时目录：

```sh
QA_DIR="$(mktemp -d "${TMPDIR:-/tmp}/local-creative-canvas-qa-XXXXXX")"
node scripts/web-qa-server.mjs "$QA_DIR"
```

夹具地址默认43219，页面明确标为测试环境，不能作为真实生图服务。旧版可选浏览器回归脚本需要自行安装Playwright，或通过 `PLAYWRIGHT_MODULE` 指定已有模块。新版Mac mini安装优先直接用Codex可用的浏览器工具验收，不需要发布者本机缓存。

可选Codex原生插件：在源码目录运行 `npm run setup`，按当前Codex支持的插件安装方式注册本地marketplace；插件标识仍为 `local-creative-canvas-plugin@local-creative-canvas-dev`。网页版不要求安装插件或重启Codex。

## 许可与来源

应用自身代码按[MIT](LICENSE)提供，保留Cowart原作者版权与[来源说明](NOTICE.md)。底层 [tldraw SDK使用独立许可](https://tldraw.dev/community/license)，不会因本仓库公开而变成MIT。tldraw允许应用源码公开，但SDK必须保留原许可；正式生产使用需相应有效许可，非商业项目可按官方说明申请hobby许可。本项目保留SDK署名与许可校验。
