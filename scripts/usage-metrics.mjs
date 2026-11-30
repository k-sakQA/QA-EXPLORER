#!/usr/bin/env node
// 指定期間の利用状況を、ローカルの記録から数えて1枚の Markdown に書き出す。送信はしない。
// 指標の定義(Q01〜Q12)と、読むもの・読まないものは docs/usage-metrics.md。
//
//   npm run metrics -- --from=2026-11-01 --to=2026-11-30
//   npm run metrics -- --from=2026-11-01 --to=2026-11-30 --out=./QA-EXPLORER_metric.md
//   npm run metrics -- --from=2026-11-01 --to=2026-11-30 --force   既存の出力ファイルを上書きする
//
// 出力先の既定はダウンロードフォルダの QA-EXPLORER_metric.md。
// リポジトリの外に置くのは、回答ファイルが誤ってコミット・公開されないようにするため。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPORTS_DIR = path.join(ROOT, 'reports');
const TARGETS_DIR = path.join(ROOT, 'qa-knowledge', 'targets');
const OUT_NAME = 'QA-EXPLORER_metric.md';
// 同梱の見本。利用の記録ではないので数えない(_ で始まるひな形も同様)
const SAMPLE_TARGETS = new Set(['hotel-example-site-takeyaqa-dev']);

const args = process.argv.slice(2);
const arg = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const force = args.includes('--force');

function parseDate(name) {
  const v = arg(name);
  const m = v && /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  const d = m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  // 2026-02-30 のような存在しない日付は、Date が繰り上げるので往復で弾く
  if (!d || d.toISOString().slice(0, 10) !== v) {
    console.error(`--${name}=YYYY-MM-DD を指定してください(指定値: ${v ?? 'なし'})`);
    process.exit(1);
  }
  return v;
}
const from = parseDate('from');
const to = parseDate('to');
if (from > to) {
  console.error(`--from(${from}) が --to(${to}) より後になっています`);
  process.exit(1);
}
const inPeriod = (date) => date >= from && date <= to;

const outPath = path.resolve(arg('out') ?? path.join(os.homedir(), 'Downloads', OUT_NAME));
if (!fs.existsSync(path.dirname(outPath))) {
  console.error(`出力先のフォルダがありません: ${path.dirname(outPath)}(--out= で指定してください)`);
  process.exit(1);
}
if (fs.existsSync(outPath) && !force) {
  console.error(`出力先に同名のファイルがあります: ${outPath}(上書きするなら --force)`);
  process.exit(1);
}

const isTarget = (name) => !name.startsWith('_') && !name.startsWith('.') && !SAMPLE_TARGETS.has(name);
const listTargets = (dir) =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && isTarget(e.name)).map((e) => e.name)
    : [];
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');

// ---- Q05 実行セッション数: session-log.md の「## Session YYYY-MM-DD (#N)」を数える ----
// 「Session #3 End Checklist」「Session Summary(累計)」のような見出しは同じセッションの節なので数えない。
// 日付と番号が同じ見出しは、あとからの「追記」なので1セッションとする。
// 番号だけで同一とみなさないのは、エージェントが番号を振り間違えて、別の日の別セッションに同じ番号を付けることがあるため。
// 番号の飛びも同じ理由で欠落の証拠にはならないので、値は出したうえで注記に回す
let sessionsInPeriod = 0;
let sessionsAll = 0;
let targetsInPeriod = 0;
let reusedNo = 0; // 別の日のセッションに同じ番号が付いている
let gapsNearPeriod = 0; // 期間にかかる位置で番号が飛んでいる
// Q06・Q11 用: セッションの「- 開始:」「- 終了:」「- 成果:」の行(loop-rules.md のセッション開始時・終了時)
let aiMinutes = 0;
let timedSessions = 0;
let outcomeSessions = 0;
let productiveSessions = 0;
for (const slug of listTargets(REPORTS_DIR)) {
  // ひな形はコメントの中にあるので、コメントを除いてから読む
  const text = read(path.join(REPORTS_DIR, slug, 'session-log.md')).replace(/<!--[\s\S]*?-->/g, '');
  const sessions = new Map(); // "番号@日付" → { no, date, body }
  for (const part of text.split(/^(?=## Session \d{4}-\d{2}-\d{2} \(#\d+\))/m)) {
    const m = /^## Session (\d{4}-\d{2}-\d{2}) \(#(\d+)\)/.exec(part);
    if (!m) continue;
    // 追記の見出しで分かれていても、同じセッションの本文としてつなげる
    const key = `${m[2]}@${m[1]}`;
    sessions.set(key, { no: Number(m[2]), date: m[1], body: (sessions.get(key)?.body ?? '') + part });
  }
  if (sessions.size === 0) continue;
  const list = [...sessions.values()];
  sessionsAll += list.length;
  const inThis = list.filter((s) => inPeriod(s.date));
  sessionsInPeriod += inThis.length;
  if (inThis.length > 0) targetsInPeriod += 1;

  for (const s of inThis) {
    const at = (label) => new RegExp(`^- ${label}: (\\d{4}-\\d{2}-\\d{2}) (\\d{2}:\\d{2})`, 'm').exec(s.body);
    const start = at('開始');
    const end = at('終了');
    if (start && end) {
      const minutes = (Date.parse(`${end[1]}T${end[2]}`) - Date.parse(`${start[1]}T${start[2]}`)) / 60000;
      // 0分以下や1日を超えるものは書き間違いとみなす。推測で直さず、時刻の記録がないセッションと同じ扱いにする
      if (minutes > 0 && minutes <= 1440) {
        aiMinutes += minutes;
        timedSessions += 1;
      }
    }
    const outcome = /^- 成果: バグ (\d+) \/ 確かめた仮説 (\d+) \/ 仕様の不明点 (\d+)/m.exec(s.body);
    if (outcome) {
      outcomeSessions += 1;
      if (Number(outcome[1]) + Number(outcome[2]) + Number(outcome[3]) > 0) productiveSessions += 1;
    }
  }

  const byNo = new Map();
  for (const s of list) byNo.set(s.no, [...(byNo.get(s.no) ?? []), s.date]);
  for (const dates of byNo.values()) if (dates.length > 1 && dates.some(inPeriod)) reusedNo += dates.length - 1;
  const nos = [...byNo.keys()].sort((a, b) => a - b);
  for (let i = 1; i < nos.length; i++) {
    if (nos[i] - nos[i - 1] === 1) continue;
    // 抜けた番号の前後のセッションの日付が期間にかかっていれば数える
    if (byNo.get(nos[i - 1]).some((d) => d <= to) && byNo.get(nos[i]).some((d) => d >= from)) {
      gapsNearPeriod += nos[i] - nos[i - 1] - 1;
    }
  }
}

// ---- Q08 確かめられた仮説の数: 期間内に立てた Hypothesis(H-YYYYMMDD-NN)のうち Status が Confirmed のもの ----
// Finding(F-)を数えないのは、バグ未満の観察メモまで含むため。仮説は Probe で確かめた結果が Status に残る。
// 期間は仮説を立てた日(ID の日付)で区切る。確定した日は記録の書式上たどれないため
// ---- Q10 見つかった仕様の不明点の数: 期間内の Finding のうち「Needs-Human: Yes [仕様]」のもの ----
// [原因](原因を特定できず判断を仰いだもの)は仕様の不明点ではないので数えない。
// 種別のない古い書き方の Yes も、どちらか分からないので数えずに注記へ回す
const hypotheses = { confirmed: 0, rejected: 0, open: 0, other: 0 };
let specQuestions = 0;
let untypedNeedsHuman = 0;
for (const slug of listTargets(TARGETS_DIR)) {
  const statusById = new Map();
  const needsHumanById = new Map();
  for (const file of ['findings.md', 'findings-archive.md']) {
    const text = read(path.join(TARGETS_DIR, slug, file)).replace(/<!--[\s\S]*?-->/g, '');
    for (const block of text.split(/^(?=#{2,4} [A-Z]+-\d{8}-\d+)/m)) {
      const m = /^#{2,4} (([FH])-(\d{4})(\d{2})(\d{2})-\d+)/.exec(block);
      if (!m || !inPeriod(`${m[3]}-${m[4]}-${m[5]}`)) continue;
      // archive へ移す途中などで両方に残っていても二重に数えないよう、ID で重複を除く
      if (m[2] === 'F') {
        const nh = /Needs-Human\**\s*[:：]\s*\**\s*Yes\s*(?:\[(仕様|原因)\])?/.exec(block);
        if (nh) needsHumanById.set(m[1], nh[1] ?? '');
        continue;
      }
      // 「- Status: Confirmed (再検証)」「- **Status**: Rejected(…)」のような表記の揺れを許す
      const status = /Status\**\s*[:：]\s*\**\s*([A-Za-z]+)/.exec(block)?.[1] ?? '';
      statusById.set(m[1], status);
    }
  }
  for (const kind of needsHumanById.values()) {
    if (kind === '仕様') specQuestions += 1;
    else if (kind === '') untypedNeedsHuman += 1;
  }
  for (const status of statusById.values()) {
    if (status === 'Confirmed') hypotheses.confirmed += 1;
    else if (status === 'Rejected' || status === 'Closed') hypotheses.rejected += 1;
    else if (status === 'Open' || status === 'Probing') hypotheses.open += 1;
    else hypotheses.other += 1; // Partially Confirmed など、確定とは言い切れないもの
  }
}
const hypothesesAll = Object.values(hypotheses).reduce((a, b) => a + b, 0);

// ---- Q09 バグ報告数: bugs/YYYY-MM-DD-*.md の件数 ----
let bugReports = 0;
for (const slug of listTargets(REPORTS_DIR)) {
  const dir = path.join(REPORTS_DIR, slug, 'bugs');
  if (!fs.existsSync(dir)) continue;
  bugReports += fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}-.+\.md$/.test(f) && inPeriod(f.slice(0, 10))).length;
}

// ---- 判定 ----
let q05;
if (sessionsAll === 0) {
  q05 = { value: '', verdict: '集計不可', note: 'セッション記録なし' };
} else if (sessionsInPeriod === 0) {
  // 記録を付け忘れた期間と、本当に使わなかった期間はログだけでは区別できない
  q05 = { value: '', verdict: '参考値', note: '期間内のセッション記録なし(未利用か記録漏れかは利用者が確認)' };
} else {
  const notes = [
    `対象 ${targetsInPeriod}件`,
    reusedNo > 0 && `番号の重複 ${reusedNo}件`,
    gapsNearPeriod > 0 && `番号の飛び ${gapsNearPeriod}件`,
  ].filter(Boolean);
  q05 = { value: String(sessionsInPeriod), verdict: 'ログ算出可', note: notes.join('・') };
}

// Q06 は AI を使った時間の合計だけを出す。従来の作業時間との比(係数)は組織の比較調査で出すので、ここでは削減量にしない
let q06;
if (sessionsInPeriod === 0) {
  q06 = { value: '', verdict: '参考値', note: '期間内のセッション記録なし' };
} else if (timedSessions === 0) {
  q06 = { value: '', verdict: '集計不可', note: '開始・終了時刻の記録なし' };
} else if (timedSessions < sessionsInPeriod) {
  // 時刻のないセッションの分だけ少なく出るので、確定値にしない
  q06 = {
    value: '',
    verdict: '参考値',
    note: `参考集計 ${Math.round(aiMinutes)}分(時刻の記録あり ${timedSessions}/${sessionsInPeriod}セッション)`,
  };
} else {
  q06 = { value: String(Math.round(aiMinutes)), verdict: 'ログ算出可', note: 'AIを使った時間の合計。削減量は組織が係数で推定' };
}

const q10 = {
  value: String(specQuestions),
  verdict: 'ログ算出可',
  note: untypedNeedsHuman > 0 ? `種別のない「人に確認が必要」${untypedNeedsHuman}件は数えていない` : '',
};

// Q11 は「役立った」の近い値でしかないので、値は出すが注記で参考指標と断る
let q11;
if (outcomeSessions === 0) {
  q11 = { value: '', verdict: '集計不可', note: '成果の記録なし' };
} else {
  q11 = {
    value: ((productiveSessions / outcomeSessions) * 100).toFixed(1),
    verdict: 'ログ算出可',
    note: `参考指標。成果の記録あり ${outcomeSessions}/${sessionsInPeriod}セッション`,
  };
}

const rows = [
  ['Q01', '普及', '導入プロジェクト数', '', 'PJ', '横断組織管理', '横断組織管理', '回答不要'],
  ['Q02', '普及', '導入率', '', '%', '横断組織管理', '横断組織管理', '回答不要'],
  ['Q03', '定着', '月間利用プロジェクト数', '', 'PJ', '横断組織管理', '横断組織管理', '回答不要'],
  ['Q04', '定着', '継続利用率', '', '%', '横断組織管理', '横断組織管理', '回答不要'],
  ['Q05', '定着', '実行セッション数', q05.value, '件', 'ログ', q05.verdict, q05.note],
  ['Q06', '生産性', '作業時間の削減効果', q06.value, '分', 'ログ＋横断組織管理', q06.verdict, q06.note],
  ['Q07', '生産性', 'テスト完遂率', '', '%', 'ログ', '集計不可', '完遂の判定ルールが未定義'],
  ['Q08', '品質', '確かめられた仮説の数', String(hypotheses.confirmed), '件', 'ログ', 'ログ算出可',
    `立てた仮説 ${hypothesesAll}件(否定・クローズ ${hypotheses.rejected}・検証中 ${hypotheses.open}・その他 ${hypotheses.other})`],
  ['Q09', '品質', 'バグ報告数', String(bugReports), '件', 'ログ', 'ログ算出可', ''],
  ['Q10', '品質', '見つかった仕様の不明点の数', q10.value, '件', 'ログ', q10.verdict, q10.note],
  ['Q11', '品質', '成果が出たセッションの割合', q11.value, '%', 'ログ', q11.verdict, q11.note],
  ['Q12', '品質', '業務への有用性評価', '', '点', '利用者回答', '要利用者回答', '1〜5点から1つ'],
];

const today = new Date().toLocaleDateString('sv-SE'); // ローカル日付の YYYY-MM-DD
const md = `# QA-EXPLORER 利用状況

- 集計期間: ${from} 〜 ${to}
- 作成日: ${today}
- 作成方法: \`npm run metrics\`(手元の記録から件数だけを数えています。どこにも送信していません)

提出の前に、このファイルの中身を確認してください。対象の名前・URL・Finding やバグの本文は含めていません。

## 回答

| ID | 評価軸 | 指標 | 値 | 単位 | 取得方法 | 判定 | 注記 |
|---|---|---|---|---|---|---|---|
${rows.map((r) => `| ${r.join(' | ')} |`).join('\n')}

## 記入のしかた

答えてほしいのは **Q12 の1問だけ** です。この期間に QA-EXPLORER が業務の役に立ったかを、1〜5点から1つ選んで「値」に書いてください。

1 = 全く役立たなかった / 2 = あまり役立たなかった / 3 = どちらとも言えない / 4 = 役立った / 5 = 非常に役立った
`;

// 書き出す前に、数えた対象の名前が紛れ込んでいないことを確かめる。
// 出力は固定の文と件数だけで組み立てているが、今後の手直しで個別情報が混ざるのを防ぐ
const slugs = new Set([...listTargets(REPORTS_DIR), ...listTargets(TARGETS_DIR)]);
const leaked = [...slugs].filter((s) => md.includes(s));
if (leaked.length > 0) {
  console.error('出力に対象の名前が含まれていたため、書き出しを中止しました');
  process.exit(1);
}

fs.writeFileSync(outPath, md, 'utf8');
const count = (v) => rows.filter((r) => r[6] === v).length;
console.log(`書き出しました: ${outPath}`);
console.log(
  `ログ算出可 ${count('ログ算出可')} / 要利用者回答 ${count('要利用者回答')} / 横断組織管理 ${count('横断組織管理')} / ` +
    `参考値・集計不可 ${count('参考値') + count('集計不可')}`,
);
console.log('提出の前に中身を確認し、Q12(有用性 1〜5点)を記入してください。');
