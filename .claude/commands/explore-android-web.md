---
description: USB でつないだ Android 端末の Chrome で、Web アプリを28観点リストに沿って自律探索テストする
argument-hint: url=<対象URL> intent=<テスト意図> [device=<端末ID>]
---

# /explore-android-web — Android 端末の Chrome での自律探索の起動

入力: $ARGUMENTS
(`url=` が対象URL、`intent=` がテスト意図、`device=` が端末ID。
intent が無ければ「広く浅く」とみなす。device は端末を1台だけつないでいるなら省略できる)

以下の2ファイルを読み、qa-explorer-android-web エージェントとして自律探索を開始せよ:

1. `.claude/agents/qa-explorer-android-web.md` — 起動手順・イテレーション手順・終了処理(Web 版との差分)
2. `qa-knowledge/loop-rules.md` — ナレッジ蓄積ループの必須ルール

要点:

- **最初に端末の Chrome につなぐ**(`npm run android-web:connect -- --device <端末ID>`)。端末が0台、
  または複数台で `device=` が無ければ、止まって人に聞く
- 端末の Chrome は普段使いのもの。操作は分離コンテキストの中だけで行い、普段のタブ・Cookie・履歴に触れない。
  mobile-mcp で端末の画面を撮らない
- 対象スラッグは `android-web-<ホスト名のスラッグ>`。PC 版の対象があれば、その findings.md と screen-map.md も読む
- 探索計画を3〜5行で報告したら、**承認を待たずに**イテレーションを開始し、
  終了条件を満たすまで自律的にループする
- 各イテレーションのチャット報告は3〜5行のみ。詳細はすべて `reports/<target-slug>/` に書く
- 画面の操作は `mcp__playwright-android-web__*`、spec の実行は
  `npm run test:android-web -- <target-slug> <絞り込み> --device <端末ID>` で行う
