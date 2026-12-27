# 小辰翻译

这是一个给 Edge 和 Chrome 用的双语翻译扩展，能对照阅读外文网页、YouTube 字幕、本地文件和网页漫画，默认使用 Microsoft 翻译，不用注册账号，也不用填 API Key。

[下载最新版](https://github.com/chujiachen167-ui/xiaochen-translate/releases/latest) [主分支修复版](https://github.com/chujiachen167-ui/xiaochen-translate/archive/refs/heads/main.zip) [安装说明](#怎么安装) [问题反馈](https://github.com/chujiachen167-ui/xiaochen-translate/issues) [许可说明](LICENSE)

## 网页阅读和划词

点插件面板里的「翻译此页面」或按 `Alt+Shift+P`，译文会排在原文下方，再点一次恢复原文。常逛的站点可以打开「自动翻译此站」，页面里有能适配的短菜单项，也可以打开「窄处优先译文」。

只想看懂一句，选中文字点「译选文」，按 `Esc` 关闭。另外，「设置 → 阅读体验 → 快捷翻译」里提供默认关闭的快捷选项，打开后按住左 `Alt` 悬停翻译段落，或按 `Alt+J` 翻译输入框中的文字。

![在 NASA Space Place 选中一句英文查看译文](screenshots/selection.jpg)

## YouTube 双语字幕

打开带 CC 字幕或自动字幕的 YouTube 视频，从面板开启双语字幕或按 `Alt+Shift+V`，无字幕视频不会自动生成。要是译文来晚了，打开「回看漏句」就能找回迟到的译文。

遇到嵌在其他网页里的 YouTube 视频，先点播放，再打开插件开启字幕。

## 文件翻译

外文文件放进「文件翻译」就能对照阅读，支持 PDF、EPUB、SRT 和 VTT 字幕、TXT 以及图片。扫描版 PDF 支持当前页本机识别，也支持并排图像 PDF。校对完成后，关闭页面前记得先导出。

## 网页漫画翻译

鼠标移到大图上点「翻译此图」，就能翻译当前图片。工具栏会根据页面自动给出「本书连译」或「连续翻译」中的一个。显示「本书连译」时，同标签页读同一本漫画可跨页续译，显示「连续翻译」则只限当前页。

遇到认错字或想换个说法，打开「对照」手动改原文和改译文，手写字目前仍会漏掉一些。

![漫画英文原图](screenshots/comic-en.jpg)

![经插件「对照」手动校对一处后的中文译图](screenshots/comic-zh.jpg)

上面是英文原图，下面是用插件「对照」手动校对过一处后的译图，当时自动识别把英文 `I` 认成了竖线。

图源来自《葬送的芙莉莲》英文片段，原作山田钟人、作画阿部司，出处见 [Know Your Meme](https://knowyourmeme.com/photos/2087776-frieren-stuck-in-mimic-chest)。

## 怎么安装

1. 打开 [Releases 最新版](https://github.com/chujiachen167-ui/xiaochen-translate/releases/latest)，在 Assets 下下载 `Source code (zip)` 并完整解压。如需最新修复，可改下 [主分支修复版](https://github.com/chujiachen167-ui/xiaochen-translate/archive/refs/heads/main.zip)。
2. 在浏览器地址栏打开 `edge://extensions` 或 `chrome://extensions`，开启开发人员模式。
3. 点击「加载解压缩的扩展」，选择包含 `manifest.json` 的目录。
4. 刷新已打开的网页，开始使用。

## 翻译通道和隐私

插件默认用 Microsoft 翻译，免 Key 就能用。改用腾讯翻译需要填你自己的 Client Key，也能接入 DeepSeek 这类 OpenAI 兼容接口或本机 Ollama。外部接口的计费按对应服务商来算，预译和重试同样可能产生费用。

图片识别在本机完成，在线翻译会把待译文字发给对应服务。网页、字幕和漫画在 Microsoft 或腾讯失败时，默认会尝试包括 Google 在内的备用服务，这个开关可以关闭。自定义模型、文件翻译和输入框翻译只会走你选定的通道。密钥和译文缓存都保存在本机。

## 许可与协作

遇到问题欢迎到 [Issues](https://github.com/chujiachen167-ui/xiaochen-translate/issues) 反馈。

本项目对非商业用途免费。分发时请附上 [LICENSE](LICENSE)，保留声明并注明修改。商用须事先取得书面授权，图标和角色若单独使用也要另获同意。第三方组件各自沿用原许可。仓库目前采用邀请协作。

<details>
<summary>本地开发与打包</summary>

需要 `Node 24`，拉下代码后可运行以下命令。

```bash
npm ci
npm run check
npm run check:comics
npm run pack
```

</details>
