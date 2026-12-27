## rapier{version}

![rapier 로고][rapier-logo] <!--md-layout:v1 width=34% wrap=around x=83% y=0.1em-->

작고 빠른 Markdown 편집기이자 노트 앱입니다. 캔버스도 있습니다. 인터넷 없이 기기에서만 작동하고, 데이터는 오래가는 형식으로 내 손에 남습니다. 사진, 그림, SVG까지 모두 평범한 Markdown 파일 하나에 담깁니다. 무료 오픈 소스이며 광고도 추적도 없습니다.

무료 글꼴: **[Gothic Web](https://rapier.website/gothic-web)**, **[Rapier Sans](https://rapier.website/rapier-sans)**

# {color:#04917a|rapier 받기}

- **[Android용 Rapier 앱](https://play.google.com/store/apps/details?id=app.rapier)** Rapier를 쓰는 가장 좋은 방법입니다. 인터넷 권한이 없고 5 MB도 안 됩니다.
- **[rapier.website](https://rapier.website)** 휴대폰에 먼저 맞췄지만 브라우저가 있으면 어디서나 잘 됩니다. 휴대폰에서 **설치**나 **홈 화면에 추가**를 탭하면 앱처럼 오프라인으로 쓸 수 있습니다.
- **[Windows용 Rapier](https://apps.microsoft.com/detail/9NMW4RS5L2PL)**, **[Linux용 Rapier(베타)](https://github.com/jackskip22/rapier/raw/main/rapier-linux)**
- **[VS Code용 Rapier](https://marketplace.visualstudio.com/items?itemName=rapier.rapier)**
- **[Rapier ChatGPT 플러그인](https://chatgpt.com/plugins/plugin_asdk_app_6abea42e87d08191b8c4419228822259)** 다른 에이전트에서는 `mcp.rapier.website/mcp`를 쓰세요.

> [!TIP]
> 오른쪽 끝의 **동그라미를 끌면** 긴 문서를 빠르게 넘기고, **탭하면** 제목이 보입니다. 이런 팁 상자는 서식 도구 막대의 **+** 버튼으로 만듭니다.

**목차(탭하면 이동)**

- [시작하기](#시작하기)
- [글쓰기](#글쓰기)
- [목록](#목록)
- [사진](#사진)
- [그리기](#그리기)
- [물감](#물감)
- [꾸미기](#꾸미기)
- [코드](#코드)
- [노트](#노트)
- [동기화](#동기화)
- [서명](#서명)
- [열기, 저장, 내보내기](#열기-저장-내보내기)
- [비교](#비교)
- [키보드](#키보드)
- [에이전트](#에이전트)
- [개발자용](#개발자용)

&nbsp;

## 시작하기

1. 오른쪽 위 **•••에서 모드를 바꿉니다.** 문서, 노트, 그리기, 서명, JPEG XL이 있습니다. 다시 열면 쓰던 곳에서 이어집니다.
2. 손잡이를 끌어 제목과 섹션의 순서를 바꿉니다. 목록에서도 됩니다.
   - [ ] 글자를 탭하면 고칠 수 있습니다.
   - [ ] 손잡이를 끌면 어떤 목록이든 순서가 바뀝니다.
   - [ ] 네모를 탭하면 체크됩니다.
3. **내 문서 만들기:** 오른쪽 위 •••를 탭하고 **새 문서**를 고르세요.

## 글쓰기

**굵게**, *기울임*, ~~취소선~~, <u>밑줄</u>, `코드`, ==형광펜==, <mark style="background-color:#35c57a">초록</mark>, <mark style="background-color:#f05a62">빨강</mark>, <mark style="background-color:#4f91f7">파랑</mark>, H<sub>2</sub>O, 1<sup>st</sup>. 어느 Markdown 앱에서나 열립니다.[^1]

> 인용은 `>`로 시작합니다.

> [!NOTE]
> 콜아웃은 `[!NOTE]`, `[!TIP]`, `[!WARNING]`으로 시작하는 인용입니다. 콜아웃을 모르는 앱에서는 인용으로 보입니다.

<details>
<summary>탭하면 펼쳐집니다</summary>

제목과 내용을 고친 뒤 바깥을 탭하면 다시 접고 펼 수 있습니다.

</details>

**+** 버튼으로 각주, 구분선, 목차, 접이식 섹션, 페이지 나누기를 넣습니다.

## 목록

1. 목록에서 서식 도구 막대의 **›** 버튼은 들여쓰기, **‹** 버튼은 내어쓰기입니다.
   1. 안쪽 번호는 새로 시작합니다.
   2. 글머리표와 번호를 섞습니다.
      - 번호 안의 글머리표
      - 하나 더
   3. 다시 바깥으로.
2. 키보드에서는 **Tab**과 **Shift Tab**입니다.

## 사진

![A][letter-a] <!--md-layout:v1 lines=4 wrap=around-->

VIF든 PNG든 서식 도구 막대의 🖼️로 넣으세요. 탭하면 크기를 바꾸거나 돌리거나 편집합니다.

사진을 Markdown 문서에 담을 만큼 작게 하려고 앞으로도 오래 쓸 JPEG XL로 변환합니다. 여기에 쓰는 MIT 오픈 소스 인코더 [rapier-jxl](https://github.com/jackskip22/rapier-jxl)은 같은 화질에서 다른 인코더보다 파일이 작습니다. 사진, GIF, 짧은 동영상을 화질 손실 없이 가장 작은 파일로 보관하세요. 무손실로 설정하면 JPEG가 원본 그대로 복원되어 지금도 나중에도 어디서나 열립니다.

[rapier.website/jxl](https://rapier.website/jxl)이나 [Windows용 JPEG XL 변환기](https://apps.microsoft.com/detail/9N1WNXSD3Z1H)에서 변환하세요. Rapier에서는 **설정**을 열고 🖼️ **JPEG XL**을 고릅니다.

## 그리기

그림이나 SVG는 서식 도구 막대의 붓 아이콘으로 넣습니다. 기본 펜은 빠른 스케치에 좋습니다. 그리기에서는 SVG와 래스터 요소가 따로 남아 언제든 고칠 수 있습니다.

![어두운 언덕 위의 오로라. 그리기로 만든 배경에 달을 그려 넣었습니다][aurora] <!--md-layout:v1 width=100%-->

![그리기로 그린, 붉은 술이 달린 레이피어][rapier-sword] <!--md-layout:v1 width=36% wrap=around x=70.84% y=4.138em-->

오로라는 **배경**입니다. 그리기에서 캔버스 아이콘을 탭하고 **배경**을 고르세요.

이 레이피어도 그림입니다. 탭하고 붓을 누르면 고칩니다. 손잡이는 튜브와 밧줄 모양을 준 선입니다. 선을 **선택**하고 **스타일 → 모양**에서 용수철, 밧줄, 튜브를 고르세요.

## 물감

![P][letter-p] <!--md-layout:v1 lines=4 wrap=around-->

C든 휴대폰이든 손가락, 마우스, 펜으로 칠하세요. 실제 물처럼 번지는 수채화, 빛의 파장으로 섞이는 색, 유화, MyPaint 붓 등이 있습니다.

Rapier에서 **설정**을 열고 🖌️ **그리기**를 고르거나 [rapier.website/watercolor](https://rapier.website/watercolor)로 가세요.

## 꾸미기

저작권이 끝난 옛 그림을 SVG로 잔뜩 모았습니다. 문서 테두리, 장식, 글자 세트가 있습니다. 새 문서의 **꾸미기** 버튼이나 그리기의 도구 메뉴에서 열거나 [rapier.website/gallery](https://rapier.website/gallery)에서 둘러보세요.

## 코드

어떤 코드 파일이든 열고 고칩니다. 왼쪽 위 파일 이름 옆의 형식을 탭하면 바꿀 수 있습니다. .md, .txt 등 여러 확장자를 알아보고 서로 바꿔 줍니다.

```js
// 붓에 남은 물감
function _rapierPaintDipLoadWord(load) {
  return load >= RAPIER_PAINT_DIP_FULL
    ? 'full'
    : load >= 0.7 ? 'well loaded'
    : load >= 0.45 ? 'half a brushful'
    : load >= 0.2 ? 'running low'
    : 'nearly dry';
}
```

## 노트

노트 하나가 Markdown 파일 하나입니다. 매일 가볍게 쓰도록 카드로 간결하게 보여 줍니다. Rapier 문서도 통째로 노트에 저장할 수 있습니다. **가져오기**로 Google Keep, Apple 메모, Evernote, Notion, Obsidian, Joplin의 노트를 옮기세요. Obsidian 보관함과 같은 파일이라 두 앱에서 모두 열립니다.

> [!TIP]
> **설정**을 열고 **노트**를 고르거나 [rapier.website/notes](https://rapier.website/notes)로 가세요.

## 동기화

노트와 설정을 내가 소유한 평범한 파일로 모든 기기에 맞춰 둡니다. 누가 데이터를 볼지 직접 정하고, 무료 저장 공간을 알뜰하게 씁니다.

- **Cloudflare로 로그인(출시 예정):** 데이터를 온전히 소유하는 가장 좋은 방법입니다. 내 무료 Cloudflare 계정을 쓰며, 카드 없이 5 GB가 무료입니다. 무료 한도는 Rapier가 알아서 지킵니다. R2를 켜면 10 GB가 늘어 모두 15 GB가 무료입니다.
- **Apple로 로그인:** 내 iCloud를 씁니다.
- **Microsoft로 로그인:** 내 OneDrive를 씁니다.
- **GitHub:** 저장소를 씁니다.
- **폴더, WebDAV, S3 호환 저장소**

rapier.website에서 무료입니다.

Android에서는 별도 앱 **Rapier Sync**(출시 예정)로 동기화합니다. 그래서 Rapier 앱은 인터넷 권한 없이 이 앱하고만 통신합니다.

## 서명

PDF 등 문서를 채우고 서명하거나, 다른 사람에게 서명을 요청하세요. 무료이고 비공개입니다.

Apple, Microsoft, Cloudflare(출시 예정) 계정으로 로그인해 서명 링크를 만들고 공유하세요. 서명하는 사람은 계정이 없어도 됩니다. **설정**을 열고 **서명**을 고르거나 [rapier.website/signature](https://rapier.website/signature)로 가세요.

Android의 서명 요청은 출시 예정입니다.

## 열기, 저장, 내보내기

쓰는 동안 초안이 남습니다. 확실히 보관하려면 **저장**을 누르세요. Android 앱에서는 한 번 저장한 파일이 입력을 멈추면 곧 자동으로 저장됩니다.

••• 메뉴의 **공유**와 **내보내기**로 텍스트, PDF, Word, 웹 페이지를 만듭니다.

**내보내기**를 누르고 **편집기 포함 파일**을 고르면 `.rapier.html` 파일로 저장됩니다. 문서와 Rapier 편집기 전체가 한 파일에 담겨, Markdown 앱이 없는 사람도 어느 브라우저에서나 오프라인으로 읽고 고칠 수 있습니다.

## 비교

설정의 **비교**는 두 문서나 코드 파일에서 달라진 곳을 보여 줍니다. 문서를 연 채 **비교**를 누르고 다른 버전을 고르면 Rapier의 비교 엔진이 바뀐 곳만 보여 줍니다.

---

## 키보드

**Ctrl**(Mac은 **Cmd**)과 함께:

| 키 | 동작 |
|---|---|
| `K` | 모든 명령 |
| `F` · `H` | 찾기 · 바꾸기 |
| `S` · `Shift S` | 저장 · 다른 이름으로 저장 |
| `Z` · `Shift Z` | 되돌리기 · 다시 실행 |
| `B` · `I` · `U` | 굵게 · 기울임 · 밑줄 |
| `.` · `,` | 위 첨자 · 아래 첨자 |
| `Alt 1` ~ `Alt 6` | 제목 |
| `Alt 0` | 본문 |
| `M` · `Shift M` | 들여쓰기 · 내어쓰기 |
| `Shift H` | 형광펜 |
| `Enter` | 페이지 나누기 |
| `Alt ,` | 설정 |

Mac에서 바꾸기는 `Cmd Option F`입니다. 글자를 선택하고 `K`를 누르면 링크가 됩니다. `Tab`과 `Shift Tab`은 목록과 코드를 들이고 내거나 표의 칸을 옮깁니다. `Esc`는 열린 창을 닫습니다.

---

## 에이전트

[Rapier ChatGPT 플러그인](https://chatgpt.com/plugins/plugin_asdk_app_6abea42e87d08191b8c4419228822259), Claude, Grok Bot, Muse 등 MCP를 쓰는 에이전트와 문서, 노트, 다이어그램, 그림, 변환 등 Rapier의 모든 기능으로 함께 작업하세요. 이 앱에서 되는 일은 에이전트도 뒤에서 쉽게 합니다. 에이전트는 문서에서 필요한 곳만 읽고, 쓰고 있는 글을 덮어쓰지 못합니다. 바뀐 곳은 모두 표시되고 되돌릴 수 있습니다.

연결하려면 `https://mcp.rapier.website/mcp`를 커넥터로 추가하세요. 계정도 키도 필요 없습니다. 동기화를 켜면 에이전트가 어디서나 노트를 찾아 읽습니다.

에이전트가 들어오면 오른쪽 동그라미가 깜빡입니다. 탭하면 메시지, 상태, 바뀐 내용이 보입니다.

에이전트는 Rapier의 SVG 도구로 고칠 수 있는 다이어그램을 만듭니다. 상자를 옮기고 마음대로 바꾸세요. **“Rapier가 어떻게 작동하는지 설명해 줘”** 라고 하면 이런 그림을 그려 줍니다.

![Rapier가 페이지를 그리는 순서: Markdown 파일, 커널, 파서, 그다음 사진을 둘러싼 글이나 보통 줄, 끝으로 화면에 보이는 것만 그립니다][agent-diagram] <!--md-layout:v1 width=100%-->

## 개발자용

```sh
npx rapier-html notes.md
npx rapier-html notes.md --view draw
npm install rapier-markdown-kit
npm install rapier-embed
npm install jpegxl
```

`rapier-html`은 문서를 전체 편집기로 엽니다. `rapier-markdown-kit`은 Markdown을 읽고 씁니다. `rapier-embed`는 내 앱에 Rapier를 넣습니다. `jpegxl`은 JPEG XL 인코더입니다. 에이전트는 `llms.txt`와 `agents.md`를 읽습니다.

Rapier는 AGPL-3.0-only 오픈 소스입니다. Markdown 키트와 JPEG XL 인코더는 MIT입니다.

&nbsp;

**다른 무료 앱**

- **Watercolor:** 번지는 물과 빛의 파장으로 섞이는 색으로 진짜 같은 수채화를 그립니다. [브라우저](https://rapier.website/watercolor), [Windows](https://apps.microsoft.com/detail/9P0C7CK0G1CM), iPhone과 iPad(출시 예정).
- **[Windows용 JPEG XL 변환기](https://apps.microsoft.com/detail/9N1WNXSD3Z1H)** iPhone과 iPad용은 출시 예정. Rapier에 든 MIT 오픈 소스 인코더 [rapier-jxl](https://github.com/jackskip22/rapier-jxl)로 사진을 JPEG XL로 변환합니다. [Obsidian](https://obsidian.md/plugins?id=jpeg-xl)과 [VS Code](https://marketplace.visualstudio.com/items?itemName=rapier.jxl)용도 있습니다.
- **[shrinker.video](https://shrinker.video)** 업로드 없이 내 기기에서 바로 동영상을 압축합니다. AV1, H.265, VP9처럼 파일이 가장 작은 코덱으로 변환합니다. [Android](https://play.google.com/store/apps/details?id=app.videoshrinker), [Windows](https://apps.microsoft.com/detail/9MZ2ZJMNSP93), [Obsidian](https://obsidian.md/plugins?id=video-shrinker)용도 있습니다.
- **Opus Converter:** [Android](https://play.google.com/store/apps/details?id=app.opusconverter), [Windows](https://apps.microsoft.com/detail/9N5JWRJKDSCQ). 변환, 압축, 자르기, 정보 편집을 합니다. 어떤 오디오나 동영상이든 아주 작은 .opus로, Opus는 MP3 등 여러 오디오 형식으로 바꿉니다.

[^1]: 각주. 화살표를 탭하면 돌아갑니다.

![파란 하늘의 구름][clouds] <!--md-layout:v1 align=center width=95.9861%-->

[rapier-logo]: @
[rapier-sword]: @ "그리기로 그린, 붉은 술이 달린 레이피어"
[agent-diagram]: @ "Rapier가 페이지를 그리는 순서: Markdown 파일, 커널, 파서, 그다음 사진을 둘러싼 글이나 보통 줄, 끝으로 화면에 보이는 것만 그립니다"
[clouds]: @ "파란 하늘의 구름"
[aurora]: @
[letter-a]: @ "A"
[letter-p]: @ "P"
