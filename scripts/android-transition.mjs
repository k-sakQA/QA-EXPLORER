#!/usr/bin/env node
// アプリ間遷移の許可リストを、探索の開始時に記録し、終了時に消す。記録がある間、guard-android.mjs が
// mobile-mcp の各ツールを前面のアプリに応じて止める(判定は android-transition-policy.mjs)。
//
//   node scripts/android-transition.mjs begin <端末ID> --web [--allow <pkg[:mode]>,...] [--hosts <host>,...]
//   node scripts/android-transition.mjs begin <端末ID> --origin <パッケージ名> [--allow <pkg[:mode]>,...]
//   node scripts/android-transition.mjs end    <端末ID>
//   node scripts/android-transition.mjs status [端末ID]
//
// --web は /explore-android-web(起点は端末の Chrome の分離タブ)、--origin は /explore-android(起点は対象アプリ)。
// 許可は人がチャットで指示した起動引数からだけ作る。ページや外部アプリの表示を見て、AI が足してはならない。
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, isInstalled, resolveDevice } from './android-common.mjs';
import { CHROME, TRANSITION_DIR, loadSession, parseAllow, parseHosts, transitionFile } from './android-transition-policy.mjs';

function takeOption(args, name) {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} の値がありません`);
  args.splice(i, 2);
  return value;
}

function takeFlag(args, name) {
  const i = args.indexOf(name);
  if (i === -1) return false;
  args.splice(i, 1);
  return true;
}

function describe(s) {
  const apps = Object.entries(s.allow);
  return [
    `  起点: ${s.mode === 'android-web' ? 'Chrome の分離タブ' : s.origin}`,
    `  許可するアプリ: ${apps.length ? apps.map(([p, m]) => `${p}(${m})`).join(', ') : '(なし。起点以外は撮らない・読まない・押さない)'}`,
    ...(s.mode === 'android-web' ? [`  許可するホスト(対象のホストのほかに): ${s.hosts.length ? s.hosts.join(', ') : '(なし)'}`] : []),
  ].join('\n');
}

function begin(rest) {
  const args = [...rest];
  const web = takeFlag(args, '--web');
  const origin = takeOption(args, '--origin');
  const allow = parseAllow(takeOption(args, '--allow'));
  const hosts = parseHosts(takeOption(args, '--hosts'));
  const serial = resolveDevice(args.shift());
  if (args.length) throw new Error(`知らない引数があります: ${args.join(' ')}`);
  if (web === Boolean(origin)) throw new Error('--web(Chrome 版)か --origin <パッケージ名>(ネイティブ版)のどちらか一方を指定してください');
  if (hosts.length && !web) throw new Error('--hosts は Chrome 版(--web)でだけ使えます');

  const session = { serial, mode: web ? 'android-web' : 'android', origin: web ? CHROME : origin, allow, hosts, startedAt: new Date().toISOString() };
  if (session.allow[session.origin]) throw new Error(`${session.origin} は起点なので、許可するアプリに入れないでください`);
  // pm path は入っていないパッケージに対して失敗の終了コードを返すので、例外も「入っていない」として扱う
  const installed = (p) => {
    try {
      return isInstalled(serial, p);
    } catch {
      return false;
    }
  };
  const missing = [session.origin, ...Object.keys(allow)].filter((p) => !installed(p));
  // 入っていないアプリを許可しても害は無いが、指定の書き間違いに気づけるよう止める
  if (missing.length) throw new Error(`端末 ${serial} に入っていないアプリがあります: ${missing.join(', ')}`);

  const previous = loadSession(serial);
  fs.mkdirSync(TRANSITION_DIR, { recursive: true });
  fs.writeFileSync(transitionFile(serial), JSON.stringify(session, null, 2));
  if (previous) console.log(`⚠️  端末 ${serial} に前回の許可リスト(${previous.startedAt})が残っていたので、置き換えました`);
  console.log(`🔒 端末 ${serial} のアプリ間遷移の許可リストを記録しました。終わったら end で消してください\n${describe(session)}`);
}

function end(rest) {
  const serial = resolveDevice(rest[0]);
  const file = transitionFile(serial);
  if (!fs.existsSync(file)) {
    console.log(`端末 ${serial} の許可リストはありません`);
    return;
  }
  fs.rmSync(file);
  console.log(`🔓 端末 ${serial} の許可リストを消しました`);
}

function status(rest) {
  const files = fs.existsSync(TRANSITION_DIR) ? fs.readdirSync(TRANSITION_DIR).filter((f) => f.endsWith('.json')) : [];
  const sessions = files.map((f) => JSON.parse(fs.readFileSync(path.join(TRANSITION_DIR, f), 'utf8'))).filter((s) => !rest[0] || s.serial === rest[0]);
  if (!sessions.length) {
    console.log('許可リストはありません(mobile-mcp のツールはフックで止めません)');
    return;
  }
  for (const s of sessions) console.log(`端末 ${s.serial}(${s.startedAt} から)\n${describe(s)}`);
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === 'begin') begin(rest);
  else if (command === 'end') end(rest);
  else if (command === 'status') status(rest);
  else throw new Error(`使い方: node scripts/android-transition.mjs <begin|end|status> ...(受け取った値: ${command ?? '(なし)'})`);
} catch (e) {
  console.error(`❌ ${e.message}`);
  console.error(`   (記録の置き場所: ${path.relative(ROOT, TRANSITION_DIR)}/)`);
  process.exit(1);
}
