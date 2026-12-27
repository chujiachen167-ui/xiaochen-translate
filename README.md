# 小辰翻译

小辰翻译是给 Edge 和 Chrome 用的浏览器扩展。读外文网页、看 YouTube 或漫画时，可以直接在当前页面对照译文，本地文件则在文件翻译页打开。默认用 Microsoft 翻译，装好就能用，不用注册账号，也不用填写 API Key。

[下载正式版](https://github.com/chujiachen167-ui/xiaochen-translate/releases/latest) · [安装说明](#怎么安装) · [主分支修复版](https://github.com/chujiachen167-ui/xiaochen-translate/archive/refs/heads/main.zip) · [反馈问题](https://github.com/chujiachen167-ui/xiaochen-translate/issues) · [许可](LICENSE)

## 网页阅读和划词

读整篇文章时，点扩展面板里的「翻译此页面」，译文就会排在每段原文下方，再点一次恢复原文，按 `Alt+Shift+P` 也能切换。常逛的站点可以打开「自动翻译此站」，菜单太窄时可以试试「窄处优先译文」。

只卡在一句话上，选中它，点「译选文」，就能单独查看译文，看完按 `Esc` 收起。

![在 NASA Space Place 网页上选中一句话并查看译文](screenshots/selection.jpg)

在「设置 → 阅读体验 → 快捷翻译」里，还能分别开启两种默认关闭的操作。按住左 `Alt` 键，把鼠标停在段落上约半秒，会单独翻译这一段。在普通输入框里按 `Alt+J`，会先预览选中文字的译文，没选中就预览全文，确认后再替换。

<details>
<summary>调整译文字号、样式和选区颜色</summary>

打开「阅读体验」，可以先对着示例看效果，下图选中的是「海盐青」。

![「阅读体验」设置页，显示译文样式、七种高亮配色和快捷翻译](screenshots/reading-settings.webp)

</details>

## YouTube 双语字幕

打开带有 CC 或自动字幕的 YouTube 视频，点「开启双语字幕」或按 `Alt+Shift+V`，画面里就会同时显示原文和译文。

[▶ 播放 Edge 双语字幕实录（16 秒）](https://cdn.jsdelivr.net/gh/chujiachen167-ui/xiaochen-translate@fed2f6cc823ef47aa541062d21fd8439e5d58c9d/screenshots/youtube-captions.mp4) · [下载演示视频（MP4，8.8 MB）](https://raw.githubusercontent.com/chujiachen167-ui/xiaochen-translate/main/screenshots/youtube-captions.mp4)

嵌在其他网站里的 YouTube 视频，先播放再开启双语字幕。碰到译文来晚了，打开「回看漏句」可以补看迟到的译文。视频本身要有字幕，插件暂不支持语音转写。

<details>
<summary>调整双语字幕的字号和位置</summary>

字幕挡住画面时，可以调小字号，或者改一下「距底部距离」，在下方预览效果。

![YouTube 双语字幕设置页，显示自动开启、字号、距底部距离和效果预览](screenshots/caption-settings.webp)

</details>

## 文件翻译

从扩展面板进入「文件翻译」，可以打开 PDF、EPUB、TXT、图片，以及 SRT 和 VTT 字幕并对照阅读。读 PDF 时，能一边看原页，一边核对原文和译文。遇到扫描件，还能在本机识别当前页。改完译文后，记得在关掉页面前导出。

![文件翻译界面中的 PDF 原页与逐段双语对照](screenshots/pdf.webp)

## 网页漫画翻译

把鼠标移到网页上的漫画大图，点「翻译此图」，译文会直接显示在图上，不用先把漫画下载下来。

下面是同一段漫画的英文原图和中文译图。识别时，英文 `I` 被认成了竖线，译图里这一处用「对照」手动改过。手写字和小字仍然可能漏掉。

![漫画英文原图](screenshots/comic-en.jpg)

![校对过一处的中文译图](screenshots/comic-zh.jpg)

片段出自《葬送的芙莉莲》，原作山田钟人，作画阿部司。[图片来源](https://knowyourmeme.com/photos/2087776-frieren-stuck-in-mimic-chest)

接着往后读时，可以留意工具栏自动显示的是哪一种。「本书连译」能在同一个标签页里跟着同一本漫画翻页，「连续翻译」只在当前页面生效。

## 怎么安装

1. 打开 [Releases](https://github.com/chujiachen167-ui/xiaochen-translate/releases/latest) 页面，展开 Assets 并下载 `Source code (zip)`，完整解压到固定目录。要试用还没发版的修复，可以直接下载 [主分支 ZIP](https://github.com/chujiachen167-ui/xiaochen-translate/archive/refs/heads/main.zip)。
2. 在地址栏输入 `edge://extensions` 或 `chrome://extensions`，打开开发人员模式。
3. 点「加载解压缩的扩展」，选择打开后能直接看到 `manifest.json` 的文件夹。
4. 刷新已经打开的网页。日后更新时，把新版本解压到原目录，再到扩展管理页点「重新加载」，最后刷新网页。

![在 Releases 页面的 Assets 下选择第一行 Source code (zip)](screenshots/install.jpg)

## 翻译通道和隐私

插件默认的 Microsoft 翻译不用填密钥。换用腾讯交互翻译时，需要填入你自己的 Client Key。也支持配置 DeepSeek 等兼容 OpenAI 的接口，或连接本机 Ollama。外部服务按各自规则计费，预译和重试同样可能产生费用。

![在翻译通道设置中选择大模型 API 并使用 DeepSeek 的示例](screenshots/model-settings.webp)

图片识别在本机完成，在线翻译会把待译文字发给对应服务商。网页、字幕和漫画在 Microsoft 或腾讯翻译失败时，默认允许改用备用服务（含 Google）。只想用指定服务时，关掉「当前服务失败时，允许改用另一家翻译」。自定义大模型、文件翻译和输入框翻译只走所选通道。密钥和译文缓存都保存在本机。

## 许可与协作

遇到问题欢迎到 [Issues](https://github.com/chujiachen167-ui/xiaochen-translate/issues) 反馈，说清你用的浏览器和复现步骤，发截图前请遮住账号和密钥。项目采用邀请制协作。

非商业用途免费。分发时请附上 [LICENSE](LICENSE)，保留权利声明，并注明修改过的地方。商用须事先取得书面授权，单独使用项目图标和角色也需另行取得同意。第三方组件沿用各自许可。

<details>
<summary>本地开发与打包</summary>

装好 Node.js 24 后，在仓库根目录运行以下命令。

```bash
npm ci
npm run check
npm run check:comics
npm run pack
```

</details>
