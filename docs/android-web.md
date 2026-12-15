# Android 端末の Chrome で Web をテストする — 仕組み・準備・コマンド

PC に USB でつないだ Android 端末の **Chrome** で Web アプリを開き、`/explore-android-web` で探索テストする。
Claude Code 専用。ネイティブアプリの探索(`/explore-android`)とは別の入口。

- 作成日: 2026-12-15(同日、実機で確認)
- エージェントが従う探索手順: [.claude/agents/qa-explorer-android-web.md](../.claude/agents/qa-explorer-android-web.md)
- 端末と adb の準備はネイティブアプリ版と同じ: [android-setup.md](android-setup.md) の §2〜3

---

## コマンド早見表

| やりたいこと | コマンド | 実行する場所 |
|---|---|---|
| 端末の Chrome を PC につなぐ | `npm run android-web:connect -- [--device <端末ID>]` | ターミナル |
| つなぐのをやめる | `npm run android-web:disconnect` | ターミナル |
| 探索テストを始める | `/explore-android-web url=<対象URL> intent=<意図> [device=<端末ID>]` | Claude Code |
| spec をまとめて再実行する | `npm run test:android-web -- <target-slug> --device <端末ID>` | ターミナル |
| spec を1本だけ再実行する | `npm run test:android-web -- <target-slug> <ファイル名の一部> --device <端末ID>` | ターミナル |

**target-slug** は `android-web-` + Web 版と同じホスト名のスラッグ。
例: `hotel-example-site.takeyaqa.dev` → `android-web-hotel-example-site-takeyaqa-dev`。
spec は `tests/generated/android-web/<target-slug>/*.android-web.spec.ts` に置かれる。

---

## 1. 準備

1. [android-setup.md](android-setup.md) の §2〜3 のとおり、adb を入れて端末の USB デバッグを有効にする
2. 端末に Chrome(`com.android.chrome`)が入っていること。chrome://flags の変更や root 化は要らない
3. Claude Code を起動し直す(`.mcp.json` に足した `playwright-android-web` を読み込ませるため。初回だけ)

---

## 2. 仕組み

```
端末の Chrome ── chrome_devtools_remote(chrome://inspect と同じデバッグ口)
      │  adb forward tcp:9322
      ▼
PC の 127.0.0.1:9322 ──┬── Playwright MCP(playwright-android-web)… 探索の目と手
                        └── @playwright/test(tests/support/android-web.ts)… spec の再実行
```

- 探索と再実行が**同じ口・同じ Playwright** を使うので、探索中に見た動きと spec の動きがずれにくい。
  spec の書き方・セレクタ・判定は PC の Web 版と同じ
- 入口は `scripts/android-web.mjs`。端末を1台に決め、Chrome が入っているか・動いているかを確かめ、転送をつなぎ、
  つながった先が `com.android.chrome` であることを `/json/version` の `Android-Package` で確かめる
- MCP の設定は起動時に固定されるので、ポートは 9322 に固定している。複数台つないでいるときは、
  **最後に `connect` した端末**が MCP の操作対象になる

### 普段使いの Chrome を汚さないための作り

端末はテスト専用ではなく、Chrome には持ち主の普段のタブ・Cookie・ログイン状態が入っている。

| 守りたいこと | 仕組み |
|---|---|
| 普段のタブ・Cookie に触れない | MCP は `isolated: true`、spec は Playwright 標準の `context` フィクスチャで、どちらも `browser.newContext()` の分離コンテキスト(シークレットと同じく、普段のプロファイルと切り離されたもの)の中だけで動く |
| 普段のタブが記録に写らない | 失敗時のスクショ・トレースは、フィクスチャがそのテストのコンテキストからだけ取る。Playwright 標準の `screenshot` / `trace` の設定は off にしている(下の「分かったこと」) |
| spec から普段のプロファイルに手を伸ばさない | `npm run test:android-web` が実行前に spec を見て、`browser.contexts()` / `connectOverCDP` があれば止める |
| 端末の画面(通知・他のアプリ)を撮らない | この版では mobile-mcp を使わない。見るのは CDP 経由のページだけ |
| 切断で Chrome を落とさない | CDP でつないだ `browser.close()` は切断だけ。Chrome と普段のタブは残る |

**採らなかった方法**: Playwright 標準の `_android.launchBrowser()`。Chrome を強制終了して起動オプションを書いたファイルを置き、
起動し直す作りで、root 化していない端末では chrome://flags の「Enable command line on non-rooted devices」を有効にしないと
そのファイルが読まれず、接続待ちのまま止まる。普段使いの Chrome を毎回強制終了するのも避けたかった。

---

## 3. 実機で分かったこと(2026-12-15、Mac + Galaxy Z Flip5 SM-F731B / Android 17 / Chrome 158)

- `adb forward tcp:9322 localabstract:chrome_devtools_remote` だけで CDP につながる(chrome://flags の変更・root 化は不要)
- 既定のコンテキストに新しいタブを開く(`contexts()[0].newPage()`)のは動くが、普段のプロファイルの中になるので使わない
- `browser.newContext()` は、**画面サイズを渡すと失敗する**(新しいタブを開くところで
  `Window state or bounds cannot be changed in the current Android configuration`)。`viewport: null` なら動く。
  MCP の設定(`playwright-mcp.android-web.json`)と spec の設定(`playwright.android-web.config.ts`)の両方で `viewport: null` にしている
- 分離コンテキストで付けた Cookie は既定のコンテキストに漏れない。閉じると、開いたタブも消える
- 画面は 360 × 744(devicePixelRatio 3)、UA は `Android 10; K`(Chrome の UA 縮小で、実際の版は出ない)
- `page.setViewportSize()` で幅を変えられる(320px で確認)
- **Playwright 標準の失敗時スクショ・トレースは、接続中の Chrome の全タブを対象にする**(`_allPages()` / `_allContexts()`)。
  普段のタブを含めて3枚撮られたのを確認した(画像は開かずに消した)。そのためフィクスチャで取り直している
- MCP の `browser_tabs` には自分が開いたタブしか出ない。普段のタブの題名・URL は見えない

### まだ確かめていないこと

- Windows での動作
- 2台以上つないだときの付け替え(`connect --device` の切り替え)
- 観点25(同じ分離コンテキストでの2タブ)と観点27(`page.clock`)
- ログインが要るサイトの探索。spec は `storage/auth.json` を読み込むが、MCP はまだ読み込まない
  (`playwright-mcp.android-web.json` の `contextOptions` に `storageState` を足せば読めるはずだが、未確認)
- Chrome 以外(Chrome Beta・Samsung Internet・アプリ内の WebView)。同じ名前のデバッグ口を持つものがあるので、
  `connect` はつながった先が `com.android.chrome` でなければ止める
