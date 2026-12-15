# Session Log

Target: `<対象URL>`
Focus: `<テスト意図>`

セッションごとに追記します。新しいセッションは必ず Session Start Checklist から始めます。

---

## Initial Snapshot (初回セッションで記入)

- Entry URL:
- 主要画面・フォーム: (画面ごとの要素・必須項目・条件付き項目・セレクタは `qa-knowledge/targets/<target-slug>/screen-map.md` に書く。ここは画面名の列挙だけ)
- 前提となるテストアカウント等:

---

<!-- セッションごとに以下のセクションをコピーして追記

## Session YYYY-MM-DD (#N)
- 開始: YYYY-MM-DD HH:MM

### Session Start Checklist
- [ ] findings.md を全件読んだ
- [ ] coverage.md の「再訪推奨」と未着手を確認した
- [ ] Open な Hypothesis / Planned な Probe を確認した
- [ ] 本セッションで狙う観点・Probe を下記に記録した

### 計画
- 狙う観点 / Probe:

### Iterations
- [Iter 1] ...

<!-- Android 版で allow-apps= を使ったときだけ。遷移ごとに1行。パッケージ名・Activity・ホスト名まで書き、
     外部アプリの画面の文言は書かない。対象外の画面に出たら「対象外の画面に出た」とだけ書く
#### アプリ間遷移 (Iter N)
| 時刻 | 前 → 後 | 契機 | 関わり方 | 期待どおりか |
|---|---|---|---|---|
| hh:mm:ss | Chrome(分離タブ <host>) → `<pkg>` | 「<操作>」 | handoff | ○ / × <何が違ったか> |
-->

<!-- 許可リスト(allow-apps=)と、端末の https の既定ブラウザは、セッション見出しの直下に1行ずつ書く -->

### Session End Checklist
- [ ] findings.md 全エントリのステータスを最新化した
- [ ] coverage.md の状態欄を最新化した
- [ ] 初めて触った画面・記述と食い違った画面を screen-map.md に反映した
- [ ] findings.md が肥大化していたらアーカイブした (loop-rules.md 参照)

### Session Summary
- 消化観点 / Probe:
- 検出バグ:
- 新規 Finding / Hypothesis:
- Open Hypothesis 残 / Planned Probe 残:
- 終了: YYYY-MM-DD HH:MM
- 成果: バグ N / 確かめた仮説 N / 仕様の不明点 N

### 次セッションへの申し送り
- 

-->
