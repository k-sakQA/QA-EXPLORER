# ナレッジ蓄積ループ — 正準ルール

探索的テストの「気づき→仮説→次の一手」ループの唯一の正準定義。
qa-explorer / qa-runner / Claude Code コマンドはすべてこのファイルに従う。

## ファイル構成

`<target-slug>` は対象URLのホスト名から生成(小文字化・ピリオドをハイフンに変換)。
例: `hotel-example-site.takeyaqa.dev` → `hotel-example-site-takeyaqa-dev`

```
qa-knowledge/
  viewpoints.md                  # 28観点リスト(基本形・読み取り専用)
  targets/<target-slug>/
    risk-input.md                # [前段/任意] リスク分析の入力(ヒアリング・資料)
    risk-register.md             # [前段/任意] リスク一覧(業務フロー単位・要人間承認)
    test-charters.md             # [前段/任意] テストチャーター(要人間承認)
    findings.md                  # Finding / Hypothesis / Probe の蓄積(核)
    findings-archive.md          # クローズ済みエントリの退避先(肥大化対策)
    screen-map.md                # 画面の構造・辿り着き方・安定したセレクタ(必要な画面だけ読む)
    derived-viewpoints.md        # 対象固有の派生観点 (DV-YYYYMMDD-NN)
    test-cases.md                # Runner モード用テストケース
reports/<target-slug>/
  coverage.md                    # 観点消化状況
  session-log.md                 # セッション経緯
  bugs/YYYY-MM-DD-viewpoint-NN-<slug>.md
```

新規対象は `qa-knowledge/targets/_template/` と `reports/_template/` の中身を
それぞれ `<target-slug>/` フォルダへコピーして立ち上げる。
既存の対象に後から増えたテンプレート(`screen-map.md` など)が無ければ、そのファイルだけ
`_template/` からコピーする。

## セッション開始時 (必須)

1. `findings.md` を全件読む(archive は読まない。関連調査が必要なときだけ検索)
2. `coverage.md` で「再訪推奨」と「未着手」を把握
3. Open な Hypothesis / Planned な Probe を把握
4. `session-log.md` に `## Session YYYY-MM-DD (#N)` を追加し、狙う観点・Probe を記録
   (N は既存の最大 Session 番号 +1。session-log は末尾の直近セッションだけ読めばよい)
5. 見出しの直下に `- 開始: YYYY-MM-DD HH:MM` を書く。時刻は推測せず、
   `node -e "console.log(new Date().toLocaleString('sv-SE').slice(0,16))"` で取る
   (利用状況の集計 `npm run metrics` が使う。書式を変えると数えられない)

## 探索中 (必須)

- **バグ検出時** (同一イテレーション内で):
  1. `reports/<target-slug>/bugs/` に `_bug-report-template.md` 形式で起票
  2. `findings.md` に `F-YYYYMMDD-NN` を登録 (Source: Bug, Bug Link 記載)
  3. 既存 Hypothesis と関連があれば Related 欄で紐付け
- **バグ未満の気づき**も Finding として記録 (Source: Observation)。
  仕様かバグか人間の判断が必要なものには `Needs-Human: Yes [仕様]` を付け、
  聞きたいことを1行の質問形式で書く (HTMLレポートの「人間に依頼」欄に転記される)。
  原因を特定できず人間の判断を仰ぐもの(下の「障害解析の鉄則」)は `Needs-Human: Yes [原因]` とする。
  種別は利用状況の集計で「見つかった仕様の不明点」だけを数えるために使う
- **Hypothesis 生成**: 2件以上の Finding で以下のいずれかが共通したら
  `H-YYYYMMDD-NN` を登録 (Born from に根拠 Finding を列挙):
  - 原因領域 (状態管理 / バリデーション / フォーカス制御 / 表示 / 計算 等)
  - 影響を受けるユーザー操作 (ブラウザバック / リロード / タブ / キーボード 等)
  - 影響を受ける UI 要素の種類 (条件付き必須 / 動的表示 / 履歴系 等)

  同時に: 最低1つの Probe (`P-YYYYMMDD-NN`) を Planned で計画し、`coverage.md` の
  該当観点を「再訪推奨」に更新 (備考に Hypothesis ID)。優先度を変えたら
  coverage.md の「優先度変更履歴」に記録。
- **Probe 実施後**: Probe Status を Done に更新し、Hypothesis の Status を
  Confirmed / Rejected に更新
- **対象固有の前提知識** (認証の癖・環境の制約・データの作り方・操作してよい範囲 等) は、
  エージェント個人のメモリではなく `findings.md` の「前提知識 (Context)」節に `C-NN` で書く。
  メモリに置くと、同じ対象を扱う他のメンバーや別の環境のエージェントに届かない。
  個人のメモリに残すのは、対象をまたぐ作業スタイルの好みだけにする
- **画面の構造** (どう辿り着くか・どのセレクタが安定か・何が出たら描画完了か) は
  `screen-map.md` に書く。Context は「誤読や事故を防ぐ前提」、screen-map は
  「画面を操作するための地図」と分ける
  - spec を書く前・画面を操作する前に、**その画面の節だけ**読む。偵察用の spec を書くのは、
    screen-map に無い画面か、記述と実物が食い違ったときだけ
  - 初めての画面に来たら、そのイテレーションのうちに節を足す。記述と実物が違ったら
    実物を正として上書きし、最終確認を更新する(食い違いそのものが仕様変更の兆しなら
    Finding にも残す)
  - スナップショットや DOM を丸ごと貼らない。要るのは次の人が迷わないための要点だけ

## 障害解析の鉄則 (必須) — 「最後に出たエラー」を原因と即断しない

テスト失敗時、特に「環境要因」「ブラウザクラッシュ」「〇〇が不安定」のように**自分の管理外の
何かのせい**にする結論を`findings.md`に書く前に、必ず以下の因果チェーンを遡って確認する。
ログの一番下に出ているエラーは時系列で最後に表面化した**症状**であることが多く、根本原因とは
限らない。

1. **最初に発生した異常は何か**: タイムスタンプ・行番号で特定する。「テストがタイムアウトした」
   「最初のアサーションが失敗した」等、時系列上もっとも早い異常を探す。
2. **その直前に何を待っていた/何を操作しようとしていたか**: 待機していたセレクタ・要素・
   リクエストを具体的に特定する。存在しない/一致しないセレクタを規定タイムアウトいっぱいまで
   待ち続けていないか(`.catch(() => {})`で握りつぶした待機の合計が積み重なっていないか)。
3. **主張したい原因(クラッシュ・環境不安定・製品バグ等)を裏付ける独立した証拠があるか**:
   ブラウザプロセスの異常終了ログ、ネットワークエラー、他のテスト・過去セッションでの再現性など。
   「後から出た二次的なエラーメッセージの文言」だけを証拠にしない。
4. 上記3点を`findings.md`に書き出してから結論を出す。独立した証拠が薄い場合は
   `Needs-Human: Yes [原因]`にして人間の判断を仰ぐか、「原因未特定、要再調査」と正直に書く。
   自テストコードの不備(セレクタ誤り等)である可能性を常に最初に疑う。

**具体例**: 外部決済サービスの埋め込みフォーム(iframe)を含む購入テストが、3回連続で
`Target page, context or browser has been closed` で失敗し、当初「iframe 操作時の
ブラウザクラッシュ」という環境要因に分類した。しかし遡ると、最初の異常は
`Test timeout of 60000ms exceeded` であり、その直前に待っていたのは**存在しないセレクタ
(`iframe[title*="card" i]`)で永遠にマッチしない frameLocator** への3項目分の fill 待機
(各 `.catch(() => {})` で握りつぶされ積み重なっていた)だった。ブラウザクラッシュを示す
独立した証拠(プロセスログ等)は一切なく、「context/browser has been closed」は
Playwright がタイムアウト後にテストを強制終了した**結果**に過ぎなかった。実際は
テストコードのセレクタ不備が根本原因だった。

## セッション終了時 (必須)

1. `session-log.md` の Session End Checklist を全てチェック
2. `findings.md` 全エントリのステータスを最新化。
   このセッションで初めて触った画面・食い違いを見つけた画面が `screen-map.md` に反映済みか確かめる
3. `coverage.md` の状態欄を最新化
4. Session Summary に消化観点・検出バグ・新規 Finding/Hypothesis 数・
   Open Hypothesis / Planned Probe の残数を記録
5. Session Summary に次の2行を、この書式のまま書く(利用状況の集計 `npm run metrics` が使う)
   - `- 終了: YYYY-MM-DD HH:MM` — 時刻は開始時と同じコマンドで取る
   - `- 成果: バグ N / 確かめた仮説 N / 仕様の不明点 N` — このセッションで起票したバグ、
     Confirmed にした Hypothesis、`Needs-Human: Yes [仕様]` を付けた Finding の数。無ければ 0
6. 「次セッションへの申し送り」を 1-3 行で書く

## coverage.md の状態定義

`未着手` / `実施中` / `消化済み` (基本パスのみ実施) / `再訪推奨` (Hypothesis により
再テスト推奨。備考に引き金 ID) / `再消化済み` / `N/A`

「再訪推奨」→「再消化済み」にできるのは: 引き金 Hypothesis が Confirmed になり関連バグを
全て起票した、または Rejected になったとき。Hypothesis が Open のまま再訪した場合は
Probe の追加実施扱いとし「再訪推奨」を維持。

## 前段(リスクベースド)との関係 — 任意

`/risk-plan` → `/risk-design` を通した場合のみ以下が加わる。通さない単独の探索的テストも
正当な使い方であり、前段は必須ではない。

- `risk-register.md` / `test-charters.md` は `Review-Status: Approved` でなければ
  後続工程の入力にしない。エージェントが自分で Approved にしてはならない
- 単独探索で見つかった「リスク分析が想定していなかった問題」は、
  `risk-register.md` の「探索由来のリスク候補」に Finding ID 付きで追記する
  (探索 → 計画の循環。次回の `/risk-plan` で正式に評価する)
- **チャーター駆動** (`/explore url=... charter=<path>`) で探索した場合:
  - 各イテレーションで `test-charters.md` の「状態」を
    `未実行` → `実行中` → `完了` / `未確認のまま終了` と更新する
  - `完了` の判断基準は**チャーターの完了条件**であって、テストの成否ではない。
    落ちてバグを起票できたなら `完了`
  - `coverage.md` の「リスクID」列に、その観点を消化したチャーターの `R-NN` を書く
  - セッション終了時、`未確認のまま終了` と `未実行` を**残存リスクとして報告する**
    (紐づくリスクID・深さ・理由つき)。「全部やりました」と読める報告をしない
  - チャーターに無い観点には手を出さない。順序・深さ・ケース数を自分で変えない

## 観点リストの扱い

- `viewpoints.md` は基本形。個別対象の都合で書き換えない
- 対象固有の観点は `derived-viewpoints.md` に `DV-YYYYMMDD-NN` として記録
- 複数対象で有効な派生観点は viewpoints.md への昇格を**ユーザーに提案**する
  (エージェント判断での自動昇格はしない)

## findings.md の肥大化対策 (トークン節約)

findings.md はセッション開始時に全件読むため、無制限に増やさない:

- セッション終了処理の際、findings.md が **約300行を超えていたら**、クローズ済み
  エントリ (Hypothesis: Confirmed/Rejected で関連バグ起票済み、Probe: Done、
  それらだけに紐づく Finding) を同フォルダの `findings-archive.md` へ移動する
- 移動時、findings.md 側に1行サマリー(`- H-YYYYMMDD-NN: <結論> → archived`)を
  「Archived Summary」セクションとして残す
- Open な Hypothesis / Planned な Probe / 未解決 Finding は絶対に移動しない
