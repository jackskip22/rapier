## rapier{version}

![rapier 标志][rapier-logo] <!--md-layout:v1 width=34% wrap=around x=83% y=0.1em-->

又小又快的 Markdown 编辑器和笔记应用，还带画布。Rapier 完全离线，只在你的设备上运行。数据归你，存成经得起时间考验的格式；照片、画作和 SVG 都放在同一个普通的 Markdown 文件里。免费、开源，没有广告，也不跟踪。

# {color:#04917a|获取 rapier}

- **[Android 版 Rapier](https://play.google.com/store/apps/details?id=app.rapier)** 使用 Rapier 的最佳方式。没有网络权限，不到 5 MB。
- **[rapier.website](https://rapier.website)** 优先为手机设计，在任何有浏览器的设备上都好用。在手机上轻点**安装**或**添加到主屏幕**，就能像应用一样离线使用。
- **[Windows 版 Rapier](https://apps.microsoft.com/detail/9NMW4RS5L2PL)** 和 **[Linux 版 Rapier](https://github.com/jackskip22/rapier/raw/main/rapier-linux)**
- **[VS Code 版 Rapier](https://marketplace.visualstudio.com/items?itemName=rapier.rapier)**
- **[Rapier ChatGPT 插件](https://chatgpt.com/plugins/plugin_asdk_app_6abea42e87d08191b8c4419228822259)** 其他智能体请使用 `mcp.rapier.website/mcp`。

> [!TIP]
> **拖动右侧边缘的圆圈**可快速浏览长文档，**轻点**它可查看标题。这样的标注框用格式工具栏的 **+** 按钮添加。

```html {#rapier-sans height=18}
@
```

免费字体：**[Gothic Web](https://rapier.website/gothic-web)** 和 **[Rapier Sans](https://rapier.website/rapier-sans)** <!--md-layout:v1 align=center-->

**目录（轻点即可跳转）**

- [从这里开始](#从这里开始)
- [写作](#写作)
- [列表](#列表)
- [图片](#图片)
- [绘图](#绘图)
- [绘画](#绘画)
- [素材库](#素材库)
- [代码](#代码)
- [笔记](#笔记)
- [同步](#同步)
- [签署](#签署)
- [打开保存和导出](#打开保存和导出)
- [对比](#对比)
- [键盘](#键盘)
- [智能体](#智能体)
- [开发者](#开发者)

&nbsp;

## 从这里开始

1. **用右上角的 ••• 切换模式**：文档、笔记、绘图、签署和 JPEG XL。Rapier 每次打开都会回到你离开的地方。
2. 拖动手柄可重新排列文档的标题和章节，列表也一样：
   - [ ] 轻点文字即可编辑。
   - [ ] 拖动手柄可重新排列任何列表项。
   - [ ] 轻点方框即可勾选。
3. **新建自己的文档**：轻点右上角的 •••，然后选择**新建**。

## 写作

**粗体**、*斜体*、~~删除线~~、<u>下划线</u>、`代码`、==高亮==、<mark style="background-color:#35c57a">绿色</mark>、<mark style="background-color:#f05a62">红色</mark>、<mark style="background-color:#4f91f7">蓝色</mark>、H<sub>2</sub>O 和 1<sup>st</sup>。任何 Markdown 应用都能打开此文件。[^1]

> 引用以 `>` 开头。

> [!NOTE]
> 标注框是以 `[!NOTE]`、`[!TIP]` 或 `[!WARNING]` 开头的引用。不支持标注框的应用会显示为引用。

<details>
<summary>轻点展开这一部分</summary>

标题和里面的内容都可以编辑。编辑后轻点别处，就能再次展开和折叠。

</details>

**+** 可添加脚注、分隔线、目录、可折叠段落、分页符，以及像顶部圆球那样的 **HTML 块**。

## 列表

1. 在列表项中，格式工具栏的 **›** 增加缩进，**‹** 减少缩进。
   1. 里面的编号重新开始。
   2. 项目符号和编号可以混用。
      - 编号里的项目符号
      - 再来一个
   3. 然后回到外层。
2. 用键盘时，按 **Tab** 和 **Shift Tab**。

## 图片

![A][letter-a] <!--md-layout:v1 lines=4 wrap=around-->

VIF、PNG 等图片，都用格式工具栏的 🖼️ 添加。轻点图片可调整大小、旋转或编辑。

图片要小，才放得进 Markdown 文档，所以 Rapier 会把它转成着眼未来的 JPEG XL。编码器 [rapier-jxl](https://github.com/jackskip22/rapier-jxl) 开源，采用 MIT 许可；同样的画质，文件比别的编码器更小。照片、GIF 和短视频都能转成 JPEG XL，画质不减，文件最小。选无损时，JPEG 还能完全还原，现在和将来哪里都能打开。

可在 [rapier.website/jxl](https://rapier.website/jxl) 或用 [Windows 版 JPEG XL 转换器](https://apps.microsoft.com/detail/9N1WNXSD3Z1H)转换。在 Rapier 中，打开**设置**，选择 🖼️ **JPEG XL**。

## 绘图

![用绘图画的两条细线组成的 §][section-sign] <!--md-layout:v1 wrap=inside x=50% y=0.2em-->

要添加绘图或其他 SVG，请用格式工具栏的画笔图标。默认的笔很适合画草图。绘图模式中，SVG 和位图元素各自独立，随时可以编辑。

这个 § 也是绘图。轻点它，再轻点画笔。用**选择**选一条线，再到**样式 → 外观**选弹簧。

要加**背景**，在绘图中轻点画布图标。

## 绘画

![P][letter-p] <!--md-layout:v1 lines=4 wrap=around-->

C 或手机上，都可以用手指、鼠标或触控笔绘画。水彩像真水一样流动，颜色按光谱混合，还有油画和 MyPaint 画笔。

在 Rapier 中，打开**设置**，选择 🖌️ **绘图**，或前往 [rapier.website/watercolor](https://rapier.website/watercolor)。

## 素材库

大量公有领域的历史图案，全部为 SVG：文档边框、饰物和花体字母。用新文档中的**素材库**按钮或绘图模式的工具菜单打开，也可在 [rapier.website/gallery](https://rapier.website/gallery) 浏览。

## 代码

可打开和编辑任何代码文件。轻点左上角文件名旁的格式即可更改。Rapier 认识 .md、.txt 等扩展名，可在它们之间切换。

```js
// 画笔上还剩多少颜料
function _rapierPaintDipLoadWord(load) {
  return load >= RAPIER_PAINT_DIP_FULL
    ? 'full'
    : load >= 0.7 ? 'well loaded'
    : load >= 0.45 ? 'half a brushful'
    : load >= 0.2 ? 'running low'
    : 'nearly dry';
}
```

## 笔记

每条笔记就是一个 Markdown 文件，以简洁的卡片显示，适合每天使用。也可以把完整的 Rapier 文档存为笔记。**导入**可以把 Google Keep、Apple 备忘录、Evernote、Notion、Obsidian 和 Joplin 的笔记搬过来。文件格式与 Obsidian 仓库一致，两个应用都能打开。

> [!TIP]
> 打开**设置**，选择**笔记**，或前往 [rapier.website/notes](https://rapier.website/notes)。

## 同步

同步让每台设备上都有你的笔记和设置，都是普通文件，归你所有。谁能看到这些数据由你决定，还能把免费存储空间用足。

- **通过 Cloudflare 登录（即将推出）**：想真正掌握自己的数据，这是最好的办法。它用你自己的免费 Cloudflare 账户，有 5 GB 免费存储空间，无需银行卡，Rapier 会自动保持在 Cloudflare 的免费额度内。开启 R2 可再得 10 GB，共 15 GB 免费空间。
- **通过 Apple 登录**：使用你自己的 iCloud。
- **通过 Microsoft 登录**：使用你自己的 OneDrive。
- **GitHub**：使用你选的仓库。
- **任何文件夹、WebDAV 或兼容 S3 的存储**

在 rapier.website 上免费。

在 Android 上，同步交给另装的 **Rapier Sync** 应用（即将推出）。Rapier 本身仍然没有网络权限，只和它通信。

## 签署

填写并签署 PDF 等文档，或发给别人签署。免费，而且私密。

用 Apple、Microsoft 或 Cloudflare（即将推出）账户登录，生成签署链接发给对方。签署人无需账户。打开**设置**，选择**签署**，或前往 [rapier.website/signature](https://rapier.website/signature)。

Android 上即将支持发起签署。

## 打开保存和导出

Rapier 会在你工作时保留草稿。要长久保留，请按**保存**。在 Android 应用中，保存过的文件会在你停止输入后自动保存。

••• 中的**分享**和**导出**可将内容发送为文本、PDF、Word 或网页。

按**导出**，选择**便携编辑器**，可将文档存为 `.rapier.html` 文件。文档和整个 Rapier 编辑器都在一个文件里，任何人都能用任何浏览器离线打开、阅读和编辑，无需安装 Markdown 应用。

## 对比

设置中的**对比**显示两个文档或代码文件之间的更改。打开一个文档，按**对比**，再选择另一个版本，Rapier 的对比引擎只显示有变化的地方。

---

## 键盘

**Ctrl**（Mac 上为 **Cmd**）加：

| 按键 | 操作 |
|---|---|
| `K` | 所有命令 |
| `F` · `H` | 查找 · 替换 |
| `S` · `Shift S` | 保存 · 另存为 |
| `Z` · `Shift Z` | 撤销 · 重做 |
| `B` · `I` · `U` | 粗体 · 斜体 · 下划线 |
| `.` · `,` | 上标 · 下标 |
| `Alt 1` 到 `Alt 6` | 标题 |
| `Alt 0` | 段落 |
| `M` · `Shift M` | 增加缩进 · 减少缩进 |
| `Shift H` | 高亮 |
| `Enter` | 分页符 |
| `Alt ,` | 设置 |

在 Mac 上，替换是 `Cmd Option F`。选中文字后按 `K` 可添加链接。`Tab` 和 `Shift Tab` 可缩进列表项和代码，或在表格中移动。`Esc` 关闭打开的窗口。

---

## 智能体

[Rapier ChatGPT 插件](https://chatgpt.com/plugins/plugin_asdk_app_6abea42e87d08191b8c4419228822259)、Claude、Grok Bot、Muse 或任何支持 MCP 的智能体，都能和你一起处理文档、笔记、图表、画作、转换，以及 Rapier 的其他一切。你在这里能做的，智能体在后台都能做。它只读取文档中需要的部分，不会覆盖你正在输入的内容。每处更改都标明位置，都能撤销。

要连接，请将 `https://mcp.rapier.website/mcp` 添加为连接器。无需账户或密钥。开启同步后，智能体可在任何地方查找和阅读你的笔记。

智能体在场时，右侧的圆圈会闪动。轻点它可查看消息、状态和更改。

Rapier 为智能体提供 SVG 工具，可制作能编辑的图表，方框可随意移动和修改。如果你说“**解释一下 Rapier 是怎么工作的**”，智能体就会画出这样的图表：

![Rapier 排版页面的过程：Markdown 文件、内核、解析器，然后是环绕图片的文字或普通的行，最后只绘制屏幕上看得到的部分][agent-diagram] <!--md-layout:v1 width=100%-->

## 开发者

```sh
npx rapier-html notes.md
npx rapier-html notes.md --view draw
npm install rapier-markdown-kit
npm install rapier-embed
npm install jpegxl
```

`rapier-html` 在完整的编辑器中打开文档。`rapier-markdown-kit` 读写 Markdown。`rapier-embed` 把 Rapier 放进你的应用。`jpegxl` 是 JPEG XL 编码器。智能体会阅读 `llms.txt` 和 `agents.md`。

Rapier 以 AGPL-3.0-only 开源。Markdown 工具包和 JPEG XL 编码器采用 MIT 许可。

&nbsp;

**更多免费应用**

- **Watercolor**：用流动的水和按光谱混合的颜色，画出真实的水彩。有[网页版](https://rapier.website/watercolor)和 [Windows 版](https://apps.microsoft.com/detail/9P0C7CK0G1CM)，iPhone 和 iPad 版即将推出。
- **[Windows 版 JPEG XL 转换器](https://apps.microsoft.com/detail/9N1WNXSD3Z1H)** iPhone 和 iPad 版即将推出。用 Rapier 内置的 MIT 开源编码器 [rapier-jxl](https://github.com/jackskip22/rapier-jxl) 将图片转换为 JPEG XL。也有 [Obsidian](https://obsidian.md/plugins?id=jpeg-xl) 版和 [VS Code](https://marketplace.visualstudio.com/items?itemName=rapier.jxl) 版。
- **[shrinker.video](https://shrinker.video)** 直接在你的设备上压缩视频，无需上传。转成文件最小的编码，如 AV1、H.265 和 VP9。也有 [Android](https://play.google.com/store/apps/details?id=app.videoshrinker) 版、[Windows](https://apps.microsoft.com/detail/9MZ2ZJMNSP93) 版和 [Obsidian](https://obsidian.md/plugins?id=video-shrinker) 版。
- **Opus Converter**：[Android](https://play.google.com/store/apps/details?id=app.opusconverter) 版和 [Windows](https://apps.microsoft.com/detail/9N5JWRJKDSCQ) 版。可转换、压缩、剪辑和编辑信息。将任何音频或视频变成极小的 .opus 文件，也可将 Opus 转换为 MP3 等多种音频格式。

[^1]: 脚注。轻点箭头可返回。

![蓝天中的云][clouds] <!--md-layout:v1 align=center width=95.9861%-->

[rapier-logo]: @
[section-sign]: @ "用绘图画的两条细线组成的 §"
[agent-diagram]: @ "Rapier 排版页面的过程：Markdown 文件、内核、解析器，然后是环绕图片的文字或普通的行，最后只绘制屏幕上看得到的部分"
[clouds]: @ "蓝天中的云"
[letter-a]: @ "A"
[letter-p]: @ "P"
