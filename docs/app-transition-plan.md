# Android のアプリ間遷移対応 — 調査結果と実装計画

Chrome 上の Web サービスを起点に、外部アプリ(決済・外部認証など)へ遷移して戻ってくる一連の行動を
探索テストできるようにするための調査と計画。

**実装状況(2026-12-15)**: フェーズ0(実機検証。Stripe の V5・V6 は保留)、フェーズ1(手順書)、フェーズ2(フックでの強制)を実装した。
ネイティブ版(フェーズ4)も手順書と許可リストだけ先に入れた。フェーズ3(遷移を含む spec の再実行)は未着手。
実装は 9章。

- 作成日: 2026-12-15
- 想定ユースケース: Chrome でサービスを開く → 購入手続き → Stripe の決済画面で PayPay を選ぶ →
  PayPay アプリへ遷移 → 決済 → Chrome に復帰 → 購入完了・購入履歴を確認
- 関連: [android-web.md](android-web.md)(Chrome 版の仕組み)、[android-support-plan.md](android-support-plan.md)(ネイティブ版の運用ルール)

---

## 0. 結論(要約)

1. **起点は `/explore-android-web`(Playwright MCP を CDP で端末の Chrome につなぐ版)にする**。
   依頼文の前提「mobile-mcp で PWA も探索できる」は現状と少し違う。Chrome 上の Web は 2026-12-15 から
   `/explore-android-web` が担当し、普段使いの Chrome を汚さないため**分離コンテキスト**の中だけで操作し、
   mobile-mcp は使わない設計になっている。Web 部分を mobile-mcp で触ると、この分離が崩れる
2. 外部アプリの区間だけ mobile-mcp を使う**ハイブリッド構成**にする。Web は Playwright(DOM・iframe が読める)、
   アプリの切り替えの検知と外部アプリの操作は mobile-mcp(`mobile_get_foreground_app`)
3. **復帰先は分離タブにならない**(フェーズ0で確認、8章)。外部アプリが戻り先 URL を開くと、**端末の既定ブラウザ**
   (検証端末では Samsung Internet)で開き、Chrome を名指ししても**普段のプロファイルの新しいタブ**で開く。
   Playwright からは見えず、普段のブラウザにタブが残る。結果の確認は「元の分離タブで購入履歴を開き直す」で行う。
   なお「始めたブラウザと違うブラウザに戻され、セッションを失う」こと自体が、対象サービスの Finding 候補になる
4. **Stripe のテストモードで PayPay アプリへ遷移するかは不明**(Stripe の公式文書に記載なし。実機検証 V5)。
   テストモードが Stripe のテスト用承認ページで完結するなら、手順 4〜5(PayPay アプリでの決済)は
   ライブモード=実決済でしか再現できず、**自律実行はしない**。汎用の仕組みは、安全な別の遷移で検証する
5. 安全側の設計の要は、**許可するアプリごとに「関わり方」を3段階で指定する**こと。決済・認証アプリの既定は
   「人が操作し、AI は前面の切り替えを待つだけ」(`handoff`)。AI は認証情報も決済の確定も扱わず、
   スクショも撮らない。これで PayPay 固有にならず、外部認証(Google・LINE ログインなど)にも同じ形で使える
6. Markdown の変更だけで**フェーズ1(人の手番を挟む探索)は実現できる**。ただし「対象外のアプリを撮らない」が
   いまはプロンプトだけで守られており、許可アプリが増えると破りやすくなるので、**フェーズ2でフックによる強制**を足す。
   遷移を含む spec の再実行(フェーズ3)はコードの変更が要る
7. Playwright Android(`_android`)の導入は**不要**。既存の CDP 接続で足りる(`_android.launchBrowser()` を採らなかった理由は android-web.md のとおり)

---

## 1. 現状の構成(2026-12-15 時点)

| 部品 | 版 | 役割 |
|---|---|---|
| `@mobilenext/mobile-mcp` | 1.0.18 | ネイティブアプリの目と手(`/explore-android`) |
| `mobilewright` / `@mobilewright/test` | 0.0.70(中に `@playwright/test` 1.63.0 を同梱) | ネイティブアプリの spec 再実行 |
| `mobilecli`(darwin-arm64) | 1.0.24 | mobile-mcp・Mobilewright の下回り |
| `@playwright/test` | 1.65.1 | Web 版・Chrome 版の spec 再実行 |
| `@playwright/mcp` | 0.0.86 | Web 版(`playwright`)と Chrome 版(`playwright-android-web`、CDP・`isolated: true`) |

安全の仕組み(現状):

| 守りたいこと | 仕組み | 強制の強さ |
|---|---|---|
| クラウド端末を使わない | `.claude/settings.json` の deny + `guard-android.mjs`(batch の中も) | フック・permission で強制 |
| アプリの入れ替え・データ消去 | 同上の ask | フック・permission で強制 |
| 対象外のアプリの画面を撮らない | エージェントの手順(`mobile_get_foreground_app` で確かめてから撮る) | **プロンプトだけ** |
| 普段の Chrome に触れない | 分離コンテキスト、`checkSpecs` で `contexts()` / `connectOverCDP` を禁止、フィクスチャで撮影範囲を限定 | コードで強制 |
| Chrome 版で端末の画面を撮らない | エージェントの手順(mobile-mcp を使わない) | **プロンプトだけ** |

---

## 2. 調査項目ごとの評価

判定: ◎ 現構成でできる / ○ 条件付きでできる / △ 回避策が要る / × 現構成では困難 / ? 実機検証が要る

(この表は検証前の見立て。#4・#5・#6 の「?」は、フェーズ0の結果(8章)で解消した。#3・#7 は未検証)

| # | 項目 | 判定 | 根拠・注意 |
|---|---|---|---|
| 1 | mobile-mcp による Chrome の起動・URL 指定・画面操作 | ○(ただし採らない) | `mobile_launch_app com.android.chrome` / `mobile_open_url`(http/https のみ。`MOBILEMCP_ALLOW_UNSAFE_URLS` は付けない)でできる。ただし**普段のプロファイルの通常タブ**で開くので、分離コンテキストの原則に反する。Web 部分は Playwright MCP で操作する |
| 2 | Chrome 内の Web 要素の取得と操作 | ◎(Playwright MCP) | `/explore-android-web` で実機確認済み。mobile-mcp でもアクセシビリティツリー経由で文言と座標は取れるが、role・状態の精度が低い |
| 3 | Stripe の iframe を含む決済画面 | ○ ? | Stripe Checkout(Stripe がホストする決済ページ)は iframe 無しで扱える。Stripe Elements はクロスオリジンの iframe で、Playwright の `frameLocator` で扱えるはず。Android の Chrome での OOPIF(別プロセスの iframe)を CDP 越しに操作できるかは**未確認(V6)** |
| 4 | 外部アプリへの遷移の検知と操作 | ○ ? | 検知は `mobile_get_foreground_app`(パッケージ名と Activity)でできる。外部アプリの操作は mobile-mcp でできる。ただし ①分離コンテキスト(シークレット相当)からの外部アプリ起動を Chrome が止める・確認ダイアログを出す可能性(**V2**)、②Chrome の「アプリで開きますか」やOSのアプリ選択はネイティブの UI で DOM に出ない、③決済アプリは画面に `FLAG_SECURE` を立てていてスクショが黒くなることが多い(**V9**) |
| 5 | 元のアプリへの復帰の検知と探索の継続 | △ ? | 前面が `com.android.chrome` に戻ったことは検知できる。問題は**戻り先 URL がどのタブで開くか**(**V3**)。普段のプロファイルの新しいタブで開くと、Playwright MCP からは見えない(`browser_tabs` は自分のタブしか出さない)。回避策: 元の分離タブで購入履歴・注文状態を開き直して確認する。セッションの Cookie は分離コンテキストにあるので、普段のタブ側では「ログアウト状態」に見えるはず(それ自体が「別ブラウザ文脈で戻るとセッションを失う」という Finding 候補) |
| 6 | Mobilewright でのアプリ間遷移を含む spec | × → コード変更で ○ | Mobilewright 単体は分離コンテキストを作れない。さらに `getByWebView` の下回り(mobilecli)は `*_devtools_remote` という名前のソケットを全部拾う作りで、**`chrome_devtools_remote`(普段の Chrome)のタブにもつながりうる**(バイナリの文字列から確認)。Chrome 版の spec で使うのは禁止すべき。代わりに **Playwright の spec(Chrome 版)の中で、Mobilewright を `connectDevice()` でライブラリとして使い、外部アプリの区間と前面の確認だけ任せる**のが筋(フェーズ3) |
| 7 | Stripe のテスト環境で PayPay への遷移を再現できるか | ? | Stripe の PayPay の文書(日本語版)はテストについて「決済手段に PayPay を選び、支払うボタンを押す」とだけ書き、テストモードで PayPay アプリに飛ぶのか、Stripe のテスト用承認ページで止まるのかを書いていない(**V5**)。そのほかの制約: 事業者の所在地が日本・JPY のみ・50〜1,000,000円、**PayPay 側の承認はリダイレクトから5分で失効**、Stripe 側の試行は1時間で失効 |

---

## 3. 期待するアウトプットへの回答

### 3.1 現状の構成で実現可能なこと

- Chrome の分離コンテキストで、商品選択〜Stripe の決済画面までの探索(既存の `/explore-android-web` そのまま)
- 決済手段の選択、外部アプリへ飛ぶボタンの押下、そこまでの spec の生成・再実行
- `mobile_get_foreground_app` による、外部アプリへの切り替わりと Chrome への復帰の検知
- 許可したアプリの区間を**人が操作し、AI は前面の切り替えを待って探索を再開する**流れ(Markdown の変更だけで可能)
- 復帰後、元の分離タブで購入完了・購入履歴を確認すること(サーバー側の状態は共有されるため)
- 遷移の履歴を session-log / decision-log に記録すること

### 3.2 現状の構成で実現困難なこと

- **実決済を伴うライブモードでの PayPay 決済の自律実行**(できても、しない。CLAUDE.md の制約)
- 普段のプロファイルの新しいタブで開いた戻り先ページを、Playwright で操作・検証すること(分離の原則と両立しない)
- 決済アプリの画面のスクショ(`FLAG_SECURE` で撮れないことが多い。撮れても残高・氏名などが写るので撮らない)
- アプリ間遷移を含む一連の流れを**1本の spec で**再実行すること(フェーズ3のコード変更が要る。しかも外部アプリ区間が人の操作なら、自動の再実行は Web 区間だけになる)
- 「対象外の画面を撮らない」の機械的な強制(いまはプロンプトだけ。フェーズ2で対応)

### 3.3 実機検証が必要なこと(フェーズ0)

| ID | 確かめること | 結果で変わること |
|---|---|---|
| V1 | CDP で作った分離コンテキストのタブが、端末の画面上でどう出るか(シークレット扱いで `FLAG_SECURE` になり mobile-mcp のスクショが黒くなるか。要素一覧に Web の中身が出るか) | Chrome 側の画面を mobile-mcp で補えるか |
| V2 | 分離コンテキストのページから、https の App Link / `intent://` で外部アプリが起動するか。Playwright のクリックが「ユーザー操作」扱いになるか。「シークレットモードから離れますか」のような確認が出るか | 起点に分離コンテキストを使えるか(使えなければ設計の見直し。下の「代替案」) |
| V3 | 外部アプリから戻るとき、戻り先 URL が ①元の分離タブ ②普段のプロファイルの新しいタブ ③Custom Tab のどれで開くか | 復帰後の確認手順と、普段の Chrome に残るタブの扱い |
| V4 | 外部アプリにいる間に Chrome がバックグラウンドで止められても、CDP 接続と Playwright MCP のタブが生きているか | 復帰後に接続をやり直す手順が要るか |
| V5 | Stripe のテストモードで PayPay を選んだときの遷移先(Stripe のテスト用承認ページか、PayPay アプリか)。ユーザーの Stripe テストアカウントで PayPay を有効にできるか | ユースケースの手順 4〜5 をテストで再現できるか |
| V6 | Stripe Elements の iframe を、端末の Chrome に CDP でつないだ Playwright で操作できるか | iframe 内の観点(入力・エラー表示)を自動化できるか |
| V7 | `mobile_get_foreground_app` が、Chrome 本体 / Chrome の中のダイアログ / Custom Tab / OS のアプリ選択(intent chooser)/ 権限ダイアログをパッケージ名・Activity で区別できるか | 許可判定の粒度 |
| V8 | Playwright の spec の中から Mobilewright の `connectDevice()` を使えるか。そのとき mobile-mcp(同じ mobilecli)と衝突しないか | フェーズ3の実現性 |
| V9 | 許可するつもりの外部アプリが `FLAG_SECURE` か(スクショが黒いか) | 外部アプリ区間のエビデンスの取り方 |

検証の題材は、**実決済が起きないもの**に限る:
- V1〜V4・V7・V9: 外部アプリへ飛ぶだけで副作用の無いリンク(例: 地図アプリで開く https リンク)を置いた検証用ページ。
  `adb reverse` で PC の localhost に置く案が最も安全(どのアプリに飛ばすかは、さかたさんに決めてもらう)
- V5・V6: さかたさんの Stripe テストアカウント(日本の事業者・JPY)で PayPay を有効にした Checkout
- V8: 既存の Android 対象の spec で十分

V1〜V4・V7・V8 の結果は 8章。V5・V6・V9 は未検証。

### 3.4 代替案(V2・V3 が不成立だった場合)

V2 は成立、V3 は「分離タブには戻らない」と確定した。下の案は採らず、「復帰後の確認は元の分離タブで行う」で進める
(戻り先のタブそのものを検証したくなったら、案 A を改めて検討する)。

| 案 | 内容 | 欠点 |
|---|---|---|
| A. テスト専用の Chromium 系ブラウザ | Chrome Beta / Dev をテスト専用に入れ、普段の Chrome と分ける。戻り先が普段のタブになる問題は「既定のブラウザをテスト中だけ切り替える」必要があり、端末設定の変更になる | 既定ブラウザは `android-device-state.mjs` の記録対象外。変えるなら記録・復元の対象に足す |
| B. Android のユーザー(仕事用プロファイル・別ユーザー)を分ける | テスト用のユーザーで Chrome と外部アプリを使う | 端末の準備が重い。人の作業 |
| C. 分離をあきらめ普段のプロファイルで操作 | 却下。CLAUDE.md の原則に反する |

---

## 4. 設計(汎用のアプリ間遷移)

### 4.1 起動引数

`/explore-android-web` と `/explore-android` に、任意の引数を足す。**指定が無ければ従来どおり**(対象以外が前面に出たら触らない)。

```
/explore-android-web url=<対象URL> intent=<意図> [device=<端末ID>]
    [allow-apps=<パッケージ名>[:<関わり方>][,...]]
    [allow-hosts=<ホスト名>[,...]]
```

例:

```
/explore-android-web url=https://shop.example.test intent="PayPay で購入して履歴に出るまで"
    allow-apps=jp.ne.paypay.android.app:handoff allow-hosts=checkout.stripe.com,hooks.stripe.com
```

- `allow-apps` の関わり方(既定は `handoff`)

  | 関わり方 | AI がしてよいこと | 想定 |
  |---|---|---|
  | `handoff` | 前面のパッケージ名を見るだけ。要素も読まない・撮らない・操作しない。人の操作を待ち、戻ってきたら再開 | 決済アプリ・認証アプリ(既定) |
  | `observe` | 要素一覧を読む(記録には画面名と結果だけ書く。個人の情報は書き写さない)。撮らない・操作しない | 遷移先が正しい画面かだけ確かめたい |
  | `operate` | 要素を読み、操作し、撮る(Finding の根拠に限る) | テスト用の自作アプリ・サンドボックス用アプリ |

- `allow-hosts`: Chrome で対象 URL のホストに加えて許可するホスト。**ドメインの判定は Playwright 側(分離コンテキスト)の URL で行う**。
  普段のプロファイルのタブ(V3 の②)は、要素一覧のアドレスバーの値でホストを確かめ、許可ホストなら要素を読むまで。撮らない・操作しない
- **許可は起動引数(=人のチャットの指示)からだけ受け取る**。ページの文言(「〇〇アプリで開く」)や外部アプリの表示を見て、AI が許可を足してはならない
- `operate` を決済アプリに付けても、**決済・承認・送金の確定ボタンは押さない**(下の 4.3)

### 4.2 前面の判定(各操作の前)

| 前面 | 判定 | 振る舞い |
|---|---|---|
| 起点(Chrome 版: 分離コンテキストのタブ / ネイティブ版: 対象アプリ) | 対象 | 従来どおり |
| `allow-apps` のアプリ | 許可区間 | 関わり方に従う。遷移履歴に記録 |
| Chrome だが分離タブではない(普段のタブ・Custom Tab) | 要確認 | アドレスバーのホストが `allow-hosts` / 対象なら要素を読むだけ。それ以外は対象外と同じ |
| Chrome の中のダイアログ・OS のアプリ選択・権限ダイアログ | 遷移の途中 | 要素を読むのは可、撮らない。**押してよいのは許可アプリ・許可ホストへ進む選択肢と「キャンセル」だけ**。「常に開く」系は選ばない(端末の既定アプリの設定が変わるため) |
| それ以外(ホーム画面・他のアプリ・通知欄) | 対象外 | 従来どおり撮らない・書き写さない。起点を `mobile_launch_app` で1回だけ前面に戻してみて、だめなら止まって人に聞く |

### 4.3 決済・認証の境界

- 認証情報(パスワード・PIN・SMS コード・生体認証)は入れない。外部アプリのログインは人が事前に済ませる
- 決済・承認・送金の**確定**は AI が押さない。`handoff` で人に渡す
- Stripe の決済画面(Web 側)は、**テストモードの表示を確かめてから**だけ進める。テストモードの表示が無ければ、
  支払うボタンの手前で止まって人に知らせる(ライブモードへの誤った接続を、決済の手前で止めるため)
- テストカード番号の入力は CLAUDE.md の「本物のクレカ番号は使わない」の範囲内(Stripe の公開テスト番号のみ)

### 4.4 探索コンテキストの維持

外部アプリへ出る前に、decision-log に**遷移前メモ**を書く。戻ってきたらこれと突き合わせる。

```markdown
#### 遷移前メモ (Iter N)
- 起点: 分離タブ #1 / https://shop.example.test/checkout
- 行き先: jp.ne.paypay.android.app (handoff)
- 期待する戻り: 購入完了画面 / 注文番号が出る / 5分以内(PayPay の承認の有効期限)
- 戻ったら確かめること: 元のタブを開き直して注文履歴に1件だけ増えていること
```

- 人の手番の待ち方: 一定間隔で `mobile_get_foreground_app` を見る。上限(例: 10分)を超えたら「戻ってこない」として記録し、人に聞く
- 戻った直後は、Playwright MCP の接続と元のタブがまだ生きているかを最初に確かめる(V4)

### 4.5 遷移履歴の記録

`session-log.md` のイテレーションの下に表で残す(テンプレートに追加)。

```markdown
#### アプリ間遷移 (Iter N)
| 時刻 | 前 → 後 | 契機 | 関わり方 | 期待どおりか |
|---|---|---|---|---|
| 10:02:11 | Chrome(分離タブ checkout.stripe.com) → jp.ne.paypay.android.app | 「PayPay で支払う」 | handoff | ○ |
| 10:04:40 | jp.ne.paypay.android.app → Chrome(普段のタブ shop.example.test) | 人が承認 | — | × 元の分離タブに戻らない |
```

- 記録するのはパッケージ名・Activity・ホスト名まで。外部アプリの画面の文言・残高・アカウント名は書かない
- 対象外の画面に出たときは「対象外の画面に出た」とだけ書く(従来どおり)

### 4.6 この種の遷移で狙う観点(28観点の読み替え)

`viewpoints.md` は読み取り専用なので、対象の `derived-viewpoints.md` に書く。

| 観点 | 狙うバグの例 |
|---|---|
| 11 状態遷移(イベント) | 外部アプリでの承認・キャンセル・失敗のそれぞれで、注文状態が正しく遷移しない |
| 12 経時変化 | 5分の承認期限を過ぎて戻ったのに「完了」と出る / 期限切れの案内が無い |
| 13 画面遷移とデータ保持 | 復帰後にカート・入力内容が消える。普段のタブで戻るとログアウト扱いになり注文が見えない |
| 17 キャンセル | 外部アプリでキャンセル・戻るキーで戻ったとき、決済中のまま固まる |
| 22 割込み | 外部アプリにいる間に元のタブで再読込・再送すると二重注文になる |
| 24 一意性 | 復帰時に完了ページが2回開かれ、注文が2件できる |

---

## 5. 改修対象ファイルと変更内容

### フェーズ1(Markdown のみ)

| ファイル | 変更内容 |
|---|---|
| `.claude/agents/qa-explorer-android-web.md` | 「アプリ間遷移(`allow-apps` 指定時のみ)」の節を追加: 4.1〜4.5 の手順。「mobile-mcp で端末の画面を撮らない」を「`allow-apps` が無ければ mobile-mcp を使わない。あるときは前面の判定と許可区間だけに使う」に改める |
| `.claude/commands/explore-android-web.md` | `argument-hint` と要点に `allow-apps` / `allow-hosts` を追加 |
| `reports/_template/session-log.md` | 「アプリ間遷移」の表の書式を追加(任意記入) |
| `reports/_template/decision-log.md` | 「遷移前メモ」の書式を追加 |
| `qa-knowledge/targets/_template/screen-map.md` | 「アプリ間フロー」の節(どのボタンでどのアプリへ行き、どこに戻るか)を追加 |
| `docs/app-transition.md`(新規。この計画書から移す) | 仕組み・実機の確認結果・分かっている制限 |
| `CLAUDE.md` | 起動コマンドの説明と、「対象アプリ以外を撮らない」に「起動時に人が許可したアプリだけは、許可した関わり方の範囲で例外」を追記 |

### フェーズ2(安全の強制。スクリプト)

| ファイル | 変更内容 |
|---|---|
| `scripts/android-transition.mjs`(新規) | `begin <端末ID> --allow <pkg:mode,...> --hosts <...>` で許可リストを `.android-state/transitions-<端末ID>.json` に書き、`end` で消す |
| `scripts/guard-android.mjs` | PreToolUse の対象に `mobile_take_screenshot` / `mobile_save_screenshot` / `mobile_start_screen_recording` / `mobile_list_elements_on_screen` / タップ系を足す。adb で前面のパッケージを読み、許可リストと関わり方に合わなければ deny。許可リストが無いときは、ネイティブ版は `--target` のパッケージだけ、Chrome 版は撮影系を deny(現在のプロンプトの規則と同じ内容を強制に置き換える) |
| `.claude/settings.json` | 上記ツールを guard のフックの matcher に追加 |
| `scripts/check-setup.mjs` | 戻していない許可リストが `.android-state/` に残っていれば知らせる |

フックの判定は「撮る直前に前面を読む」ので、判定と撮影の間に画面が切り替わる隙間は残る(完全には防げない)。
それでもプロンプトだけより大きく減らせる。

### フェーズ3(遷移を含む spec の再実行。コード)

| ファイル | 変更内容 |
|---|---|
| `tests/support/android-web.ts` | `device` フィクスチャ(Mobilewright の `connectDevice()`、`autoAppLaunch: false`)と、`expectForeground(pkg)` / `waitForReturn({ timeout })` / `handoff(説明)` の補助を追加。`handoff` は既定で `test.skip` 相当(CI・無人実行では人の手番を飛ばし、Web 区間だけ検証) |
| `scripts/android-web.mjs` | テレメトリ停止の環境変数を付ける。`checkSpecs` で `getByWebView` / `webViewBridge` も禁止(普段の Chrome のタブにつながりうるため) |
| `playwright.android-web.config.ts` | 必要なら遷移を含む spec のタイムアウトを延ばす(人の手番を含むため) |

### フェーズ4(ネイティブ版への展開)

`/explore-android` にも同じ `allow-apps` を足す(ネイティブアプリ → 外部認証アプリ → 戻る)。
Mobilewright の spec では `device.getForegroundApp()` / `device.launchApp()` がそのまま使える。

---

## 6. 既存機能への影響とリスク

| 対象 | 影響 | 対策 |
|---|---|---|
| `/explore`(PC の Web 版) | なし(触るファイルが違う) | — |
| `/explore-android-web`(引数なし) | 手順書の分岐が増える | 引数なしは従来の手順をそのまま通ることを、フェーズ1のあと hotel-example-site で1セッション回して確かめる |
| `/explore-android`(引数なし) | フェーズ2で guard の判定が増える | 許可リストが無いときの判定を、今のプロンプトの規則と同じにする。既存の Android 対象で回帰を見る |
| guard のフック | mobile-mcp の呼び出しごとに adb を1回呼ぶので遅くなる(体感で数百 ms) | 撮影系と要素一覧だけに絞る |

リスク:

- **普段の Chrome にタブが残る**(V3 が②の場合)。AI は普段のタブを閉じられない(`contexts()` 禁止)。人が閉じる前提にし、
  セッション終了時の報告に必ず含める
- **端末の既定アプリの設定が変わる**(OS のアプリ選択で「常に」を押すと戻せない)。4.2 で禁止する
- **外部アプリの画面の個人情報**(残高・氏名・電話番号)が要素一覧で AI の会話に入る。`handoff` を既定にし、
  `observe` / `operate` でも記録に書き写さない
- **ライブモードへの誤接続**。4.3 の「テストモードの表示を確かめてから進む」で決済の手前で止める
- プロンプトの規則が増えて、Sonnet のエージェントが守り切れない(エージェントは `model: sonnet`)。フェーズ2の強制で補う

---

## 7. 段階的な実装計画

| フェーズ | 内容 | 成果物 | 前提 |
|---|---|---|---|
| 0 | 実機検証 V1〜V9(コードは書かない。手動 + 使い捨ての確認スクリプトはスクラッチに置く) | この文書の 2 章・3.3 章を結果で更新 | 検証用の遷移先アプリ、Stripe テストアカウント(V5) |
| 1 | Markdown の変更(5章のフェーズ1) | エージェント手順・テンプレート・CLAUDE.md | フェーズ0で V2 が成立 |
| 2 | 許可リストのフックによる強制 | `android-transition.mjs`、guard の拡張 | フェーズ1 |
| 3 | 遷移を含む spec の再実行 | `tests/support/android-web.ts` の拡張 | V8 が成立 |
| 4 | ネイティブ版への展開 | `/explore-android` の `allow-apps` | フェーズ2 |

フェーズ1と2は同じ PR にするのが望ましい(許可を広げる変更と、それを強制する変更を分けて出さない)。

---

## 8. フェーズ0の結果(2026-12-15、Galaxy Z Flip5 SM-F731B / Android 17 / Chrome 158.0.8127.107)

検証の方法: PC 上の使い捨てのページ(`adb reverse` で端末の `127.0.0.1:8765` に見せる)を分離タブで開き、
読み込み時に分離タブだけに Cookie を付けた。サーバーにはリクエストごとに Cookie を記録し、
戻り先がどの文脈(分離タブか普段のプロファイルか)で開いたかを、画面を見ずに Cookie の有無で判定した。
遷移先は Google マップ(`geo:` の受け口を持つ)。マップの画面は読まず撮らず、前面のパッケージ名だけを見た。

| ID | 結果 | 詳細 |
|---|---|---|
| V1 | **分離タブは撮影禁止の画面になる** | 分離タブが前面のとき、mobile-mcp のスクショは真っ黒(ステータスバーとナビゲーションバーだけ写る)。要素一覧には Web の中身は出ず、`ウェブ表示` という枠と、Chrome のアドレスバー(`url_bar` にホストとパス)・タブ数ボタンだけが出る。**分離タブの Web の中身を mobile-mcp で補う手段は無い**。Web の観察は Playwright だけで行う |
| V2 | **成立(条件付き)** | 分離タブからの `intent://`(パッケージ名とスキームを指定)で、確認ダイアログ無しにマップが起動した(シークレットモードでも止められない)。条件: ①遷移先は **BROWSABLE な受け口**(ディープリンク・App Link)を持つアプリに限る。ランチャー用の起動口(MAIN / LAUNCHER)しか無いアプリ(電卓)は起動されず、`S.browser_fallback_url` に飛ぶ。②指定したパッケージに受け口が無く、フォールバック先の URL も無いと、**Play ストア**(`com.android.vending`)の透明な画面が開く。決済アプリが未インストールの場合もこうなるはず |
| V2' | **Playwright の操作が止まる(重要)** | 外部アプリへ飛ぶリンクを Playwright でクリックすると、遷移が完了しないので `waiting for scheduled navigations to finish` で時間切れになる。さらに、**そのあとのクリックはすべて「ナビゲーションの完了待ち」で止まる**。`browser_evaluate` は動く。ページを開き直す(`browser_navigate`)と直る。→ 手順書に「外部アプリへ飛ぶクリックの時間切れは失敗扱いにしない。戻ったら元のページを開き直してから続ける」と書く。spec では `noWaitAfter` 相当の扱いが要る(フェーズ3で確かめる) |
| V3 | **分離タブには戻らない** | Chrome を名指しして戻り先 URL を開く(`am start -a VIEW -d <URL> -p com.android.chrome`)と、**Cookie 無し=普段のプロファイルの新しいタブ**で開いた。Playwright の `browser_tabs` には出ない。さらに、この端末の **https の既定ブラウザは Samsung Internet**(`com.sec.android.app.sbrowser`)で、パッケージを名指ししない戻り(外部アプリの多くはこれ)は Chrome ですらなく Samsung Internet で開く(`cmd package resolve-activity` で確認。実際には開いていない) |
| V4 | **接続は保たれる** | マップに出ている間も、戻ったあとも、CDP の接続・分離タブ・Cookie はそのまま使えた(数十秒の範囲。長時間バックグラウンドに置いて Chrome が止められた場合は未確認)。ランチャーから Chrome を起動すると、**最後に前面だったタブ**が出る。普段のタブが前面になったあとでも、Playwright のタブの選択(`browser_tabs select` = `bringToFront`)で**分離タブを前面に戻せた** |
| V4' | **`visibilityState` は当てにならない** | 普段のタブが前面に出ている間も、分離タブの `document.visibilityState` は `visible` のままだった。マップに出ている間も `visibilitychange` は記録されなかった(Play ストアの透明な画面のときも同じ)。「分離タブが画面に出ているか」を Web 側から判定する手段にはならない |
| V7 | **区別できる** | `mobile_get_foreground_app` で、Chrome 本体(`com.android.chrome` / `...chrome.Main`)、Play ストア(`com.android.vending` / `...TransparentMainActivityPrivate`)、権限ダイアログ(`com.google.android.permissioncontroller` / `...GrantPermissionsActivity`)を区別できた。**分離タブと普段のタブは区別できない**(どちらも `chrome.Main`)。見分けるには、要素一覧のアドレスバーのホストと、タブ数ボタンのラベル(分離タブのときは分離コンテキストのタブ数になる)を使う |
| V8 | **使える** | Mobilewright の `connectDevice({ platform: 'android', deviceId })` をライブラリとして使い、0.8秒で接続して `getForegroundApp()` を読めた。mobile-mcp と同時に使っても互いに壊れなかった。ただし Mobilewright の前面情報にはパッケージ名・アプリ名・版だけで、**Activity は含まれない**(権限ダイアログの区別はパッケージ名でできる) |

検証中の出来事(安全面):

- 遷移先のマップが位置情報の権限ダイアログを出した。押すとマップの権限設定が変わるので触らず、Chrome を前面に戻してからマップを終了した。
  → 手順書の 4.2 に「**権限ダイアログは押さない**(許可・拒否のどちらも端末の設定を変える)。起点を前面に戻して、人に知らせる」を足す
- `adb shell uiautomator dump` は、既知のとおり mobile-mcp の使用中は失敗した
- 普段の Chrome に `127.0.0.1:8765/return?case=b-chrome` のタブが1つ残った(V3 で開いたもの)。手順書のとおり AI からは閉じない

設計への反映(4章の修正点):

1. 4.1 の `allow-hosts` は「分離タブの URL で判定」に限る。普段のタブ・既定ブラウザで開いた戻り先は、**許可ホストでも読まない**
   (アドレスバーのホストを見て「戻り先が分離タブの外で開いた」と記録するまで)
2. 4.2 の前面判定に「分離タブかどうか」を足す: アドレスバーのホストとタブ数ボタンのラベルで判定し、普段のタブなら
   `browser_tabs select` で分離タブを前面に戻してから続ける
3. 4.2 の「遷移の途中」の表から、権限ダイアログを外す(読んでよいが押さない)
4. 4.4 の待ち方に「外部アプリへ飛ぶクリックは時間切れになるのが正常。戻ったら元のページを開き直す」を足す
5. 既定ブラウザは端末の環境因子として、session-log の再現環境(機種 / Android / Chrome)に並べて記録する
6. 6章のリスクに「戻り先が既定ブラウザ(Chrome 以外)で開き、そのブラウザにタブが残る」を足す

### 8.1 電卓での一巡(許可アプリの仕組みの確認)

Stripe(V5・V6)はいったん保留とし、許可アプリの代わりに Samsung の電卓(`com.sec.android.app.popupcalculator`)で、
「分離タブ → 許可アプリ → 分離タブ」を一巡させた。

**前提の制約**: 電卓の受け口はランチャー用(MAIN / LAUNCHER)だけで、BROWSABLE な受け口もスキームも無い
(`dumpsys package` で確認)。そのため **Web のリンクから電卓へは飛べない**(V2 の条件)。電卓へは
`mobile_launch_app` で入った。これは「購入の途中で人が別のアプリに切り替えて戻る」(観点22 割込み)の形にあたる。
Web からの起動そのものは V2(マップ)で確認済み。

| 確かめたこと | 結果 |
|---|---|
| 前面の判定 | `mobile_get_foreground_app` が `電卓 (com.sec.android.app.popupcalculator), activity: ...Calculator` を返した |
| V9(撮影) | 電卓は撮影禁止ではなく、スクショが普通に撮れた。要素一覧の resource-id はすべて `com.sec.android.app.popupcalculator:id/...` で、許可アプリの要素だけを選び出せる(ほかに常駐のエッジパネル `com.sec.android.app.launcher:id/...` が毎回混ざる。これは書き写さない) |
| 操作(`operate`) | 押せた。ただし **バッチ(`mobile_batch_commands`)の途中で画面が変わると、残りの ref が振り直し後の番号で解決され、別の要素を押す**ことが分かった(1回目のタップで操作ヒントの吹き出しが消え、`1 + 2` のつもりが `8 0 +` になった)。→ 許可アプリでは、画面が変わりうる操作はバッチにまとめず1つずつ押し、押す前に要素一覧を取り直す。`=` は押していない(電卓の履歴に残るため)。最後に `C` で消した |
| 復帰 | `mobile_launch_app com.android.chrome` で、最後に前面だった**分離タブがそのまま前面に戻った**(アドレスバーのパスとタブ数「1 個」で確認) |
| 探索の継続 | 切り替え前に入れた入力欄の値・Cookie は残っており、復帰後の Playwright のクリックも通った(Web 側でナビゲーションが起きていないので、V2' の「クリックが止まる」は起きない) |

一巡の途中で起きたこと(原因は未特定):

- 一巡を始める直前、端末の Chrome で外部サイトの名前解決に失敗し(`ERR_NAME_NOT_RESOLVED`)、分離タブの入力欄のクリックも
  「表示・安定待ち」で時間切れになった。約1分後には両方とも通った。直前に約6分操作が空いていたが、画面の消灯は10分設定なので、
  消灯が原因とは言い切れない。→ 手順書に「操作が空いたあとに名前解決の失敗・クリックの時間切れが出たら、すぐバグ扱いせず
  1回やり直す。再現したら端末の状態(画面の点灯・ネットワーク)を確かめる」と書く

### 8.2 残りの検証

| ID | 状態 | 必要なもの |
|---|---|---|
| V5 | 保留(Stripe はいったん対象外) | 日本の事業者・JPY 設定で PayPay を有効にした Stripe のテストアカウントと、それを使う決済画面 |
| V6 | 保留 | 同上(Stripe Elements を使う画面なら iframe の確認になる) |
| V9 | 電卓では確認済み | 実際に許可するアプリ(決済アプリは撮影禁止のことが多いので、使うときに改めて確かめる) |
| — | 未確認 | Web のリンクから起動でき、かつ**戻り先 URL を開いて戻ってくる**、副作用の無いアプリ。現状、戻りは `am start` での模擬だけ。本物の戻りを確かめるなら、テスト用の小さなアプリ(ディープリンクを受け、承認・キャンセルを押すと戻り先 URL を開くだけのもの)を作るのが確実 |

---

## 9. 実装(フェーズ1・2)

### 使い方

```
/explore-android-web url=<対象URL> intent=<意図> allow-apps=<pkg>[:handoff|observe|operate],... [allow-hosts=<host>,...]
/explore-android package=<対象> intent=<意図> allow-apps=<pkg>[:handoff|observe|operate],...
```

エージェントは起動時に許可リストを記録し、終了時に消す(人が手で扱うこともできる)。

```bash
node scripts/android-transition.mjs begin <端末ID> --web --allow <pkg[:mode],...> [--hosts <host,...>]   # Chrome 版
node scripts/android-transition.mjs begin <端末ID> --origin <対象のパッケージ名> --allow <pkg[:mode],...> # ネイティブ版
node scripts/android-transition.mjs status
node scripts/android-transition.mjs end <端末ID>
```

### 変えたファイル

| ファイル | 内容 |
|---|---|
| `scripts/android-transition-policy.mjs`(新規) | 許可リストの読み書き、前面のアプリの読み取り(`dumpsys activity activities` の `topResumedActivity`)、ツールごとの判定 |
| `scripts/android-transition.mjs`(新規) | 許可リストの `begin` / `end` / `status`。記録は `.android-state/transitions/<端末ID>.json` |
| `scripts/guard-android.mjs` | mobile-mcp の全ツールで、許可リストがある端末だけ判定する |
| `.claude/settings.json` | guard の matcher を `Bash\|mcp__mobile-mcp__.*` に広げた |
| `scripts/check-setup.mjs` | 消し忘れた許可リストを、セッション開始時に知らせる |
| `.claude/agents/qa-explorer-android-web.md`・`.claude/commands/explore-android-web.md` | 「アプリ間遷移」の節、起動引数、終了処理 |
| `.claude/agents/qa-explorer-android.md`・`.claude/commands/explore-android.md` | 同上(Chrome 版との差分だけ) |
| `reports/_template/session-log.md`・`decision-log.md`、`qa-knowledge/targets/_template/screen-map.md` | 遷移の表、遷移前メモ、アプリ間フロー |
| `CLAUDE.md` | 起動引数と、「対象外を撮らない」の例外 |

### フックの判定(許可リストがある端末だけ)

| ツール | 止めない条件 |
|---|---|
| 前面の取得・端末一覧・画面サイズ・向き・アプリ一覧・クラッシュ | いつでも |
| スクショ・保存・録画 | 前面が `operate` のアプリ、またはネイティブ版の対象アプリで、かつ前面が変わってから1.5秒以上たっている(下の注) |
| 要素一覧 | 前面が `observe` 以上のアプリ、ネイティブ版の対象アプリ、Chrome 版の Chrome(どのタブが前面かを見るため)、OS のアプリ選択・権限ダイアログ |
| タップ・入力・スワイプ・ボタン | 前面が `operate` のアプリ、またはネイティブ版の対象アプリ |
| アプリの起動 | 起点(Chrome / 対象アプリ)、`observe` 以上のアプリ |
| アプリの終了 | ネイティブ版の対象アプリ、`observe` 以上のアプリ(Chrome 版の Chrome は終了させない) |
| URL を開く | ネイティブ版だけ(Chrome 版では普段のプロファイルで開くので止める) |
| バッチ | 起動・終了・URL・ボタンを他の手順と混ぜない。残りの手順は上の表で判定 |

- 前面のアプリを読めないとき(端末が外れた等)は、止める方に倒す
- 許可リストが無い端末には何もしない(既存の `/explore-android` と、`allow-apps=` 無しの `/explore-android-web` は従来どおり)
- 判定は呼び出しの直前に前面を読むので、読んでから撮るまでに画面が切り替わる隙間は残る
- 注(撮影の待ち): 実装後の実機確認で、電卓を起動した直後のスクショに**切り替えのアニメーション中の直前のアプリ(Chrome)の画面**が
  写った(このときは撮影禁止の分離タブで黒かった)。前面のアプリ名はアニメーションより先に切り替わるので、前面の判定だけでは防げない。
  そこでフックが前面を見た時刻を許可リストの記録(`foreground`)に残し、前面が変わってから1.5秒たつまで撮影を止めるようにした。
  時刻はフックが呼ばれたときにしか見ないので、実際の切り替えより遅く数える(止める方に倒れる)

### 実機での確認(2026-12-15、9章の実装後)

| 確かめたこと | 結果 |
|---|---|
| 許可リストが無い端末 | 何も止めない(既存の Bash・クラウド端末の判定はそのまま効く) |
| 模擬の入力(前面が Chrome、電卓 `operate`・マップ `handoff`) | スクショ・タップ・ボタン・URL・Chrome の終了・マップの起動・切り替えを含むバッチを止め、前面の取得・要素一覧・電卓の起動・Chrome の起動・要素一覧だけのバッチは通した |
| 本物の呼び出し | 許可していない YouTube の終了を止めた。電卓の起動 → 直後の撮影を止め、要素一覧のあとの撮影は通した(電卓だけが写った)。タップは通った。Chrome に戻ると撮影を止めた |
| `begin` の入力チェック | 関わり方の書き間違い、入っていないアプリ、起点を許可に入れる、`--web` / `--origin` の指定漏れを止めた |
| 消し忘れの通知 | 許可リストが残っていると、セッション開始時のフック(`check-setup.mjs`)が `end` のコマンドを示した |

### 未対応(フェーズ3以降)

- 遷移を含む spec の再実行。現状は「外部アプリへ進む手前まで」と「戻ったあとの確認」に分け、外部アプリの区間は manual-tests に回す
- Stripe(V5・V6)、本物の戻り(戻り先 URL を開く外部アプリ)の確認

---

## 参考

- [Stripe: PayPay 決済](https://docs.stripe.com/payments/paypay?locale=ja-JP)(対応条件・5分の承認期限・1時間の試行期限)
- [Stripe: PayPay 決済の受け付け](https://docs.stripe.com/payments/paypay/accept-a-payment)(テストの記載は「PayPay を選んで支払うボタンを押す」のみ)
