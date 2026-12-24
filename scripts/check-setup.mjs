#!/usr/bin/env node
/**
 * 依存関係のセットアップ状態を確認する (Node 組み込みモジュールのみ使用。node_modules が無くても動く)
 *
 *   node scripts/check-setup.mjs          … 人が読む形式で結果を表示 (npm run setup:check)
 *   node scripts/check-setup.mjs --hook   … Claude Code の hook 用。問題があるときだけ JSON を出力
 *
 * 確認内容:
 *   1. Node.js のバージョン (Playwright の要件 >=18。既知の脆弱性がある版は警告のみ)
 *   2. package.json と package-lock.json の食い違い (誰かが依存を足して lock を更新し忘れた等)
 *   3. node_modules が package-lock.json どおりに入っているか (clone 直後 / pull で lock が変わった後)
 *   4. インストール済み Playwright の版に対応する Chromium がダウンロード済みか
 *   5. Playwright MCP が使う Google Chrome があるか (警告のみ)
 *   6. Android 版: .mcp.json の mobile-mcp でテレメトリが止まっているか
 *   7. Android 版: Node.js が Mobilewright の要件 (22.12 以上) を満たすか (警告のみ。Web 版は動く)
 *   8. Android 版: 前回のセッションで戻していない端末設定の記録・アプリ間遷移の許可リスト (.android-state/) が残っていないか (警告のみ)
 *
 * Android 版の JDK・Android SDK・端末の確認はここではしない (npm run android:doctor に任せる)。
 * Web 版だけを使う人に、毎回 Android の不足を知らせないため。
 *
 * hook として .claude/settings.json の SessionStart と PostToolUse(Bash: git pull 等の後) から呼ばれる。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK = process.argv.includes('--hook');

const readJson = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
};

/** hook の入力 (stdin の JSON)。PostToolUse では git 系コマンドの後だけ確認する */
function readHookInput() {
  if (!HOOK || process.stdin.isTTY) return null;
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8') || 'null');
  } catch {
    return null;
  }
}

const GIT_UPDATE = /\bgit\s+(pull|merge|rebase|checkout|switch|reset|stash\s+pop)\b/;

/**
 * 系列ごとの、既知の脆弱性が修正済みの最低バージョン (2026-12-07 のセキュリティリリース)
 * https://nodejs.org/en/blog/vulnerability/december-2026-security-releases
 * 表に無い系列 (奇数版・EOL) は修正版が出ないので判定しない。新しいリリースが出たら更新する
 * (24 系を上げたら、推奨版として書いている .nvmrc も合わせて上げる)
 */
const NODE_SECURE_MIN = { 22: '22.24.0', 24: '24.24.0', 26: '26.15.0' };

const versionLess = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
};

/** Node の解決順 (from から上の node_modules を順に探す) で、パッケージのフォルダを見つける */
function findPackageDir(name, from) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate;
    if (dir === ROOT || dir === path.dirname(dir)) return null;
  }
}

/**
 * Web テストが実際に使う playwright-core (@playwright/test → playwright → playwright-core の順にたどる)。
 * node_modules 直下の playwright-core を見ないのは、ほかのパッケージが Playwright を別の版で固定していると、
 * 直下にはそちらの版が入ることがあるため (Web テストの Chromium と版がずれる。Mobilewright 0.0.x がそうだった)
 */
function webPlaywrightCoreDir() {
  const test = findPackageDir('@playwright/test', ROOT);
  const pw = test && findPackageDir('playwright', test);
  return (pw && findPackageDir('playwright-core', pw)) ?? path.join(ROOT, 'node_modules', 'playwright-core');
}

function playwrightCacheDir(coreDir) {
  const env = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (env === '0') return path.join(coreDir, '.local-browsers');
  if (env) return path.resolve(env);
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  if (process.platform === 'win32')
    return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright');
  return path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), '.cache'), 'ms-playwright');
}

function chromeInstalled() {
  const candidates = {
    darwin: ['/Applications/Google Chrome.app', path.join(os.homedir(), 'Applications', 'Google Chrome.app')],
    win32: [
      path.join(process.env.PROGRAMFILES ?? 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ],
    linux: ['/opt/google/chrome/chrome'],
  }[process.platform];
  return !candidates || candidates.some((p) => fs.existsSync(p));
}

function check() {
  const problems = []; // テストが動かないもの
  const warnings = []; // 動くが一部の機能に影響するもの
  const commands = [];

  // 1. Node.js
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 18) {
    problems.push(`Node.js ${process.versions.node} は古すぎます (Playwright は 18 以上が必要)`);
    return { problems, warnings, commands: ['Node.js 18 以上 (LTS 推奨) を入れ直す'] };
  }
  // テスト自体は動くので problems にはしない (exit 1 で作業を止めるほどではなく、更新は人が判断する)
  const secureMin = NODE_SECURE_MIN[major];
  if (secureMin && versionLess(process.versions.node, secureMin)) {
    warnings.push(`Node.js ${process.versions.node} には既知の脆弱性があります (${major}.x の修正版は ${secureMin})`);
    commands.push(`Node.js を ${secureMin} 以上に更新する (https://nodejs.org/ja/download)`);
  }

  const pkg = readJson(path.join(ROOT, 'package.json')) ?? {};
  const lock = readJson(path.join(ROOT, 'package-lock.json'));
  const installed = readJson(path.join(ROOT, 'node_modules', '.package-lock.json'));

  // 2. package.json と lock の食い違い
  let lockOutdated = false;
  if (lock?.packages?.['']) {
    const root = lock.packages[''];
    for (const field of ['dependencies', 'devDependencies']) {
      const want = pkg[field] ?? {};
      const have = root[field] ?? {};
      const names = new Set([...Object.keys(want), ...Object.keys(have)]);
      for (const n of names) if (want[n] !== have[n]) lockOutdated = true;
    }
  }

  // 3. node_modules が lock どおりか
  const stale = [];
  if (!fs.existsSync(path.join(ROOT, 'node_modules'))) {
    problems.push('node_modules がありません (clone 直後の状態)');
  } else if (lock?.packages) {
    const have = installed?.packages ?? {};
    for (const [key, meta] of Object.entries(lock.packages)) {
      if (!key) continue;
      const cur = have[key];
      if (!cur) {
        if (!meta.optional) stale.push(`${key.replace(/^.*node_modules\//, '')} (未インストール)`);
      } else if (cur.version !== meta.version) {
        stale.push(`${key.replace(/^.*node_modules\//, '')} ${cur.version} → ${meta.version}`);
      }
    }
    if (stale.length) {
      const shown = stale.slice(0, 5).join(', ') + (stale.length > 5 ? ` ほか${stale.length - 5}件` : '');
      problems.push(`node_modules が package-lock.json と食い違っています: ${shown}`);
    }
  }

  const depsNeedInstall = problems.length > 0;
  if (lockOutdated) {
    problems.push('package.json と package-lock.json が食い違っています (lock の更新漏れの可能性)');
    commands.push('npm install');
  } else if (depsNeedInstall) {
    commands.push('npm ci   # package-lock.json どおりに入れ直す (node_modules は作り直される)');
  }

  // 4. Playwright のブラウザ (依存を入れ直す場合は版が変わるので、無条件でインストールを案内する)
  const coreDir = webPlaywrightCoreDir();
  const browsersJson = readJson(path.join(coreDir, 'browsers.json'));
  if (depsNeedInstall || lockOutdated || !browsersJson) {
    commands.push('npx playwright install chromium   # 入っていれば数秒で終わる');
  } else {
    const cache = playwrightCacheDir(coreDir);
    const missing = browsersJson.browsers
      .filter((b) => b.name === 'chromium' || b.name === 'chromium-headless-shell')
      .map((b) => `${b.name.replace(/-/g, '_')}-${b.revision}`)
      .filter((dir) => !fs.existsSync(path.join(cache, dir)));
    if (missing.length) {
      const ver = readJson(path.join(coreDir, 'package.json'))?.version;
      problems.push(`Playwright ${ver ?? ''} 用の Chromium が未ダウンロードです (${missing.join(', ')})`);
      commands.push('npx playwright install chromium');
    }
  }

  // 5. Playwright MCP (既定で Google Chrome を使う)
  if (!chromeInstalled()) {
    warnings.push('Google Chrome が見つかりません。/explore で使う Playwright MCP のブラウザ操作が失敗します');
    commands.push('Google Chrome を通常の方法でインストールする (または npx playwright install chrome)');
  }

  // 6. mobile-mcp のテレメトリ停止 (未リリースの顧客アプリを扱うので必須。docs/android-support-plan.md)
  const mobileMcp = readJson(path.join(ROOT, '.mcp.json'))?.mcpServers?.['mobile-mcp'];
  if (mobileMcp) {
    const missing = ['MOBILEMCP_DISABLE_TELEMETRY', 'MOBILEWRIGHT_DISABLE_TELEMETRY'].filter((k) => !mobileMcp.env?.[k]);
    if (missing.length) {
      problems.push(`.mcp.json の mobile-mcp でテレメトリが止まっていません (env に ${missing.join(' / ')} がありません)`);
      commands.push(`.mcp.json の mcpServers["mobile-mcp"].env に ${missing.map((k) => `"${k}": "1"`).join(', ')} を戻す`);
    }
  }

  // 7. Mobilewright の Node.js 要件
  if (versionLess(process.versions.node, '22.12.0')) {
    warnings.push(`Node.js ${process.versions.node} では Android 版 (Mobilewright) が動きません (22.12 以上が必要)。Web 版はそのまま動きます`);
    commands.push('Android 版を使うなら Node.js 22.12 以上 (LTS 推奨) に更新する');
  }

  // 8. 戻していない端末設定 (scripts/android-device-state.mjs の記録が残っている = 前回のセッションが途中で終わった)
  const stateDir = path.join(ROOT, '.android-state');
  if (fs.existsSync(stateDir)) {
    for (const f of fs.readdirSync(stateDir).filter((n) => n.endsWith('.json'))) {
      const s = readJson(path.join(stateDir, f));
      if (!s?.serial) continue;
      warnings.push(`端末 ${s.serial} の設定が ${s.savedAt} の記録から戻っていません (前回のセッションが途中で終わった可能性)`);
      commands.push(`端末 ${s.serial} をつないで node scripts/android-device-state.mjs end ${s.serial}`);
    }
  }
  // アプリ間遷移の許可リスト。残っていても危なくはない(残っている間はフックが止める方に働く)が、
  // 次のセッションで意図しない許可が効き続けないよう知らせる
  const transitionDir = path.join(stateDir, 'transitions');
  if (fs.existsSync(transitionDir)) {
    for (const f of fs.readdirSync(transitionDir).filter((n) => n.endsWith('.json'))) {
      const s = readJson(path.join(transitionDir, f));
      if (!s?.serial) continue;
      warnings.push(`端末 ${s.serial} のアプリ間遷移の許可リスト (${s.startedAt} から) が残っています (前回のセッションが途中で終わった可能性)`);
      commands.push(`node scripts/android-transition.mjs end ${s.serial}`);
    }
  }

  return { problems, warnings, commands };
}

const input = readHookInput();
const event = input?.hook_event_name ?? 'SessionStart';
if (event === 'PostToolUse' && !GIT_UPDATE.test(input?.tool_input?.command ?? '')) process.exit(0);

const { problems, warnings, commands } = check();

if (!HOOK) {
  if (!problems.length && !warnings.length) {
    console.log('✅ セットアップ OK (依存関係・Playwright ブラウザとも揃っています)');
    process.exit(0);
  }
  for (const p of problems) console.log(`❌ ${p}`);
  for (const w of warnings) console.log(`⚠️  ${w}`);
  console.log('\n次を実行してください:');
  for (const c of commands) console.log(`  ${c}`);
  process.exit(problems.length ? 1 : 0);
}

if (!problems.length && !warnings.length) process.exit(0);

const when = event === 'PostToolUse' ? 'git の更新で' : 'このリポジトリで';
const summary = [...problems, ...warnings].map((s) => `- ${s}`).join('\n');
const cmdList = commands.map((c) => `  ${c}`).join('\n');
console.log(
  JSON.stringify({
    systemMessage: `⚠️ ${when}セットアップが必要な状態です\n${summary}\n実行するコマンド:\n${cmdList}`,
    hookSpecificOutput: {
      hookEventName: event,
      additionalContext: [
        `[setup-check] ${when}テスト実行に必要な依存関係が揃っていません。`,
        summary,
        '推奨コマンド (上から順に):',
        cmdList,
        '対応: 次の応答の冒頭で、ユーザーに不足内容と上のコマンドを簡潔に伝え、実行してよいか確認すること。',
        'ユーザーの依頼がテスト実行を含む場合は、セットアップを先に済ませる提案をすること。',
        '許可を得たら実行する。npm ci / npm install / npx playwright install はネットワークと',
        'ホームディレクトリ配下のキャッシュ (~/Library/Caches/ms-playwright 等) への書き込みが必要なため、',
        'サンドボックス内で失敗したらサンドボックス外で再実行する。完了後 `node scripts/check-setup.mjs` で再確認する。',
      ].join('\n'),
    },
  }),
);
