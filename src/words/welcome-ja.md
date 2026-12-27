## rapier{version}

![Rapierのロゴ][rapier-logo] <!--md-layout:v1 width=34% wrap=around x=83% y=0.1em-->

軽くて速い、キャンバス付きのMarkdownエディタ兼ノートアプリです。すべて端末内で動き、オフラインで使えます。データはあなたのもので、長く残る形式で保存します。文書は1つのMarkdownファイルで、画像も絵もSVGもその中に入ります。無料でオープンソース、広告も追跡もありません。

無料フォント: **[Gothic Web](https://rapier.website/gothic-web)**、**[Rapier Sans](https://rapier.website/rapier-sans)**

# {color:#04917a|Rapierを入手}

- **[Android版Rapier](https://play.google.com/store/apps/details?id=app.rapier)** いちばんのおすすめです。インターネット権限なし、5 MB未満。
- **[rapier.website](https://rapier.website)** スマホを第一に作っていますが、ブラウザがあればどの端末でも快適です。スマホでは**インストール**か**ホーム画面に追加**をタップすると、アプリのようにオフラインで使えます。
- **[Windows版Rapier](https://apps.microsoft.com/detail/9NMW4RS5L2PL)**と**[Linux版Rapier(ベータ)](https://github.com/jackskip22/rapier/raw/main/rapier-linux)**
- **[VS Code版Rapier](https://marketplace.visualstudio.com/items?itemName=rapier.rapier)**
- **[ChatGPTのRapierプラグイン](https://chatgpt.com/plugins/plugin_asdk_app_6abea42e87d08191b8c4419228822259)** 他のAIエージェントでは`mcp.rapier.website/mcp`を使います。

> [!TIP]
> 右端の**丸をドラッグ**すると長い文書を一気に移動でき、**タップ**すると見出しが並びます。このような囲みは、書式バーの **+** で作れます。

**目次(タップで移動)**

- [はじめに](#はじめに)
- [文章](#文章)
- [リスト](#リスト)
- [画像](#画像)
- [描画](#描画)
- [絵](#絵)
- [素材集](#素材集)
- [コード](#コード)
- [ノート](#ノート)
- [同期](#同期)
- [署名](#署名)
- [保存と書き出し](#保存と書き出し)
- [比較](#比較)
- [キーボード](#キーボード)
- [AIエージェント](#aiエージェント)
- [開発者向け](#開発者向け)

&nbsp;

## はじめに

1. **右上の•••でモードを切り替えます。** 文書、ノート、描画、署名、JPEG XLがあります。次に開くと、前回の続きから始まります。
2. つまみをドラッグすると、見出しやセクションを並べ替えられます。リストの中でも使えます。
   - [ ] 文字をタップすると編集できます。
   - [ ] どの種類の項目も、つまみで並べ替えられます。
   - [ ] 四角をタップするとチェックが付きます。
3. **自分の文書を作るには**、右上の•••をタップして**新規**を選びます。

## 文章

**太字**、*斜体*、~~取り消し線~~、<u>下線</u>、`コード`、==マーカー==、<mark style="background-color:#35c57a">緑</mark>、<mark style="background-color:#f05a62">赤</mark>、<mark style="background-color:#4f91f7">青</mark>、H<sub>2</sub>O、1<sup>st</sup>。どのMarkdownアプリでも開けます。[^1]

> 引用は`>`で始めます。

> [!NOTE]
> 囲みは、`[!NOTE]`、`[!TIP]`、`[!WARNING]`で始まる引用です。対応していないアプリでは引用として表示されます。

<details>
<summary>タップして開く</summary>

題名も中身も編集できます。外側をタップすると、また開閉できるようになります。

</details>

**+** では、脚注、区切り線、目次、折りたたみ、改ページを追加できます。

## リスト

1. 書式バーの **›** で項目を下げ、 **‹** で戻します。
   1. 中の番号は1から始まります。
   2. 記号と番号は混ぜられます。
      - 番号の中の記号
      - もう1つ
   3. ここで元の段に戻ります。
2. キーボードでは**Tab**と**Shift Tab**です。

## 画像

![A][letter-a] <!--md-layout:v1 lines=4 wrap=around-->

VIFもJPEGも、書式バーの🖼️で追加できます。画像をタップすると、サイズの変更、回転、編集ができます。

Markdown文書に埋め込めるよう、画像は将来も安心なJPEG XL形式で小さくします。使うのはMITライセンスのオープンソースエンコーダ[rapier-jxl](https://github.com/jackskip22/rapier-jxl)で、同じ画質なら他のエンコーダより小さくなります。画像、GIF、短い動画を、画質を保ったまま最小の容量で保管できます。「ロスレス」ならJPEGを完全に元へ戻せるので、今もこれからも、どこでも使えます。

変換は[rapier.website/jxl](https://rapier.website/jxl)か[Windows版JPEG XL Converter](https://apps.microsoft.com/detail/9N1WNXSD3Z1H)で。Rapierでは**設定**を開き、🖼️ **JPEG XL**を選びます。

## 描画

図やSVGは、書式バーの筆のアイコンで文書に追加します。最初に選ばれているペンは、手早いスケッチに向いています。描画モードでは、SVGと画像を別々のまま編集できます。

![暗い丘の上のオーロラ。描画モードで作った背景に、月を描き足したもの][aurora] <!--md-layout:v1 width=100%-->

![描画モードで描いた、赤い房の付いたレイピア][rapier-sword] <!--md-layout:v1 width=36% wrap=around x=70.84% y=4.138em-->

オーロラは**背景**です。描画モードで紙のアイコンをタップし、**背景**を選びます。

このレイピアも描画です。タップしてから筆を押すと編集できます。柄は、線をパイプとロープにしたものです。**選択**で線を選び、**見た目**で、ばね、ロープ、パイプに変えられます。

## 絵

![P][letter-p] <!--md-layout:v1 lines=4 wrap=around-->

Cならマウス、スマホなら指やペンで描けます。流体の計算と光の波長に基づく混色で本物のように広がる水彩、油彩、MyPaintの筆などがあります。

Rapierで**設定**を開いて🖌️ **描画**を選ぶか、[rapier.website/watercolor](https://rapier.website/watercolor)へ。

## 素材集

著作権の切れた歴史的な図版を集めた、膨大なSVG集です。ページの枠、装飾、飾り文字があります。新しい文書の**素材集**ボタンか、描画モードの道具メニューから開きます。[rapier.website/gallery](https://rapier.website/gallery)でも見られます。

## コード

どんなコードファイルも開いて編集できます。左上のファイル名の横にある形式をタップすると、.md、.txtなどに切り替えられます。

```js
// 筆に残っている絵具の量
function _rapierPaintDipLoadWord(load) {
  return load >= RAPIER_PAINT_DIP_FULL
    ? 'full'
    : load >= 0.7 ? 'well loaded'
    : load >= 0.45 ? 'half a brushful'
    : load >= 0.2 ? 'running low'
    : 'nearly dry';
}
```

## ノート

ノートは1件が1つのMarkdownファイルで、カードとして並びます。毎日のメモに向いた、すっきりした画面です。Rapierの文書もノートに保存できます。**読み込む**で、Google Keep、Appleのメモ、Evernote、Notion、Obsidian、Joplinから移せます。ファイルはObsidianの保管庫と同じ形なので、どちらのアプリでも開けます。

> [!TIP]
> **設定**を開いて**ノート**を選ぶか、[rapier.website/notes](https://rapier.website/notes)へ。

## 同期

ノートと設定を、あなたのファイルとしてすべての端末にそろえます。誰がデータを見られるかは自分で決められ、無料の保存容量を活かせます。

- **Cloudflareでサインイン(近日公開)** データを完全に自分で持てる、いちばんのおすすめです。ご自身の無料のCloudflareアカウントを使います。カード不要で5 GBまで無料、無料枠を超えないようRapierが自動で調整します。R2をオンにすると10 GB増え、合計15 GBまで無料です。
- **Appleでサインイン** ご自身のiCloudを使います。
- **Microsoftでサインイン** ご自身のOneDriveを使います。
- **GitHub** リポジトリを使います。
- **フォルダ、WebDAV、S3互換ストレージ**

rapier.websiteでは無料です。

Androidでは、別アプリの**Rapier Sync**(近日公開)で同期します。Rapier本体はインターネット権限を持たず、このアプリとだけやり取りします。

## 署名

PDFなどの文書に署名や記入をしたり、署名を依頼したりできます。無料で、プライバシーも守ります。

Apple、Microsoft、Cloudflare(近日公開)のアカウントでサインインし、署名リンクを作って送ります。署名する人にアカウントは要りません。**設定**を開いて**署名**を選ぶか、[rapier.website/signature](https://rapier.website/signature)へ。

Androidでの署名の依頼は近日公開です。

## 保存と書き出し

作業中は下書きが自動で残ります。確実に残すには**保存**を押します。Androidアプリでは、一度保存したファイルは、入力を止めると自動で保存されます。

•••の**共有**と**書き出し**で、テキスト、PDF、Word、ウェブページにして渡せます。

**書き出し**で**エディタ付きHTML**を選ぶと、`.rapier.html`ファイルになります。文書とRapierのエディタが1つのファイルに入り、Markdownアプリがなくても、誰でもブラウザでオフラインのまま読んで編集できます。

## 比較

設定の**比較**で、2つの文書やコードの違いがわかります。文書を開いて**比較**を押し、別のバージョンを選ぶと、変わったところだけを表示します。

---

## キーボード

**Ctrl**(Macでは**Cmd**)と一緒に:

| キー | 操作 |
|---|---|
| `K` | すべてのコマンド |
| `F` · `H` | 検索 · 置換 |
| `S` · `Shift S` | 保存 · 別名で保存 |
| `Z` · `Shift Z` | 元に戻す · やり直す |
| `B` · `I` · `U` | 太字 · 斜体 · 下線 |
| `.` · `,` | 上付き · 下付き |
| `Alt 1`～`Alt 6` | 見出し |
| `Alt 0` | 段落 |
| `M` · `Shift M` | 下げる · 戻す |
| `Shift H` | マーカー |
| `Enter` | 改ページ |
| `Alt ,` | 設定 |

Macの置換は`Cmd Option F`です。文字を選んで`K`を押すとリンクになります。`Tab`と`Shift Tab`は、リストやコードの字下げと、表の移動に使います。`Esc`で閉じます。

---

## AIエージェント

[ChatGPTのRapierプラグイン](https://chatgpt.com/plugins/plugin_asdk_app_6abea42e87d08191b8c4419228822259)、Claude、Grok Bot、MuseなどMCP対応のエージェントと、文書、ノート、図、絵、変換など、Rapierのすべての機能を一緒に使えます。あなたがこのアプリでできることは、エージェントにもできます。読むのは文書の必要な部分だけで、入力中の文章を上書きすることはありません。変更した場所はすべて表示され、いつでも元に戻せます。

接続するには、`https://mcp.rapier.website/mcp`をコネクタに追加します。アカウントもキーも不要です。同期をオンにすると、エージェントがどこからでもノートを探して読めます。

エージェントがいる間は、右の丸が脈打ちます。タップすると、メッセージ、状況、変更が見られます。

エージェントはSVGで編集できる図を作るので、箱を動かすなど自由に直せます。「**Rapierの仕組みを説明して**」と頼むと、このような図を描きます。

![Rapierがページを組む流れ。Markdownファイル、カーネル、パーサーを通り、文字を画像のまわりか普通の行に並べ、画面に見える部分だけを描く][agent-diagram] <!--md-layout:v1 width=100%-->

## 開発者向け

```sh
npx rapier-html notes.md
npx rapier-html notes.md --view draw
npm install rapier-markdown-kit
npm install rapier-embed
npm install jpegxl
```

`rapier-html`は文書をエディタごと開きます。`rapier-markdown-kit`はMarkdownを読み書きします。`rapier-embed`はRapierをアプリに組み込みます。`jpegxl`はJPEG XLエンコーダです。エージェントは`llms.txt`と`agents.md`を読みます。

RapierはAGPL-3.0-onlyのオープンソースです。MarkdownキットとJPEG XLエンコーダはMITです。

&nbsp;

**ほかの無料アプリ**

- **Watercolor** 流体の計算と光の波長に基づく混色で、本物のような水彩を描けます。[ブラウザ版](https://rapier.website/watercolor)、[Windows版](https://apps.microsoft.com/detail/9P0C7CK0G1CM)、iPhone・iPad版(近日公開)。
- **[Windows版JPEG XL Converter](https://apps.microsoft.com/detail/9N1WNXSD3Z1H)** iPhone・iPad版は近日公開。Rapierと同じMITライセンスのオープンソースエンコーダ[rapier-jxl](https://github.com/jackskip22/rapier-jxl)で、画像をJPEG XLに変換します。[Obsidian版](https://obsidian.md/plugins?id=jpeg-xl)と[VS Code版](https://marketplace.visualstudio.com/items?itemName=rapier.jxl)もあります。
- **[shrinker.video](https://shrinker.video)** 動画をアップロードせず、端末内ですぐに圧縮します。AV1、H.265、VP9など、容量が最も小さくなるコーデックに変換します。[Android版](https://play.google.com/store/apps/details?id=app.videoshrinker)、[Windows版](https://apps.microsoft.com/detail/9MZ2ZJMNSP93)、[Obsidian版](https://obsidian.md/plugins?id=video-shrinker)もあります。
- **Opus Converter** [Android版](https://play.google.com/store/apps/details?id=app.opusconverter)と[Windows版](https://apps.microsoft.com/detail/9N5JWRJKDSCQ)。変換、圧縮、カット、情報の編集ができます。音声や動画を小さな.opusに、OpusをMP3などの音声形式に変換します。

[^1]: 脚注です。矢印をタップすると戻ります。

![青空の雲][clouds] <!--md-layout:v1 align=center width=95.9861%-->

[rapier-logo]: @
[rapier-sword]: @ "描画モードで描いた、赤い房の付いたレイピア"
[agent-diagram]: @ "Rapierがページを組む流れ。Markdownファイル、カーネル、パーサーを通り、文字を画像のまわりか普通の行に並べ、画面に見える部分だけを描く"
[clouds]: @ "青空の雲"
[aurora]: @
[letter-a]: @ "A"
[letter-p]: @ "P"
