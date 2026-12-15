#!/usr/bin/env node
// Android 端末の Chrome で Web を探索・再実行するときの入口。npm スクリプトから使う。
//
//   npm run android-web:connect -- [--device <端末ID>]
//   npm run android-web:disconnect
//   npm run test:android-web -- <target-slug> [ファイル名の一部...] [--device <端末ID>] [Playwright のオプション]
//
// 端末の Chrome がもともと開いているデバッグ口(chrome_devtools_remote。chrome://inspect と同じもの)を
// adb forward で PC の固定ポートに持ってきて、Playwright MCP と @playwright/test の両方から CDP でつなぐ。
// Playwright 標準の _android.launchBrowser() を使わないのは、Chrome を強制終了して起動し直すうえ、
// root 化していない端末では chrome://flags を変えないと起動オプションが読まれず、接続待ちのまま止まるため。
//
// 普段使いの Chrome につなぐので、操作はすべて分離コンテキスト(シークレットと同じく、普段のタブ・Cookie・
// 履歴と切り離されたもの)の中で行う。既定のコンテキスト(普段のプロファイル)には触れない。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, adb, isInstalled, resolveDevice } from './android-common.mjs';

/** .mcp.json の playwright-android-web と同じ値。MCP の設定は起動時に固定されるので、ポートは動的に決めない */
export const CDP_PORT = 9322;
const CDP_URL = `http://127.0.0.1:${CDP_PORT}`;
const SOCKET = 'chrome_devtools_remote';
const CHROME = 'com.android.chrome';
const SPEC_ROOT = path.join(ROOT, 'tests', 'generated', 'android-web');
const CONFIG = path.join(ROOT, 'playwright.android-web.config.ts');

function fail(message) {
  console.error(`❌ ${message}`);
  process.exit(1);
}

function takeOption(args, name) {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (!value || value.startsWith('--')) fail(`${name} の値がありません`);
  args.splice(i, 2);
  return value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function hasDevtoolsSocket(serial) {
  return adb(['shell', 'cat', '/proc/net/unix'], { serial }).includes(`@${SOCKET}`);
}

/** いま tcp:9322 をどの端末に向けているか(adb forward --list は全端末分を返す) */
function currentForwards() {
  return adb(['forward', '--list'])
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter(([, local]) => local === `tcp:${CDP_PORT}`)
    .map(([serial, , remote]) => ({ serial, remote }));
}

async function fetchVersion() {
  const res = await fetch(`${CDP_URL}/json/version`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`${CDP_URL}/json/version が ${res.status} を返しました`);
  return res.json();
}

/**
 * 端末を決め、Chrome のデバッグ口を tcp:9322 に転送し、つながった先が端末の Chrome であることを確かめる。
 * 前の接続が別の端末を向いていたら付け替える(MCP は常に tcp:9322 を見るので、向き先がそのまま操作対象になる)
 */
async function connect(device) {
  const serial = resolveDevice(device);
  if (!isInstalled(serial, CHROME)) throw new Error(`端末 ${serial} に Chrome (${CHROME}) が入っていません`);

  if (!hasDevtoolsSocket(serial)) {
    // デバッグ口は Chrome のプロセスが動いている間だけ開く。URL を渡さずに起動するのは、普段のプロファイルに
    // 余計なタブを作らないため(前回開いていたタブが前面に出るだけ)
    console.log('… Chrome が動いていないので起動します');
    adb(['shell', 'am', 'start', '-n', `${CHROME}/com.google.android.apps.chrome.Main`], { serial });
    for (let i = 0; i < 20 && !hasDevtoolsSocket(serial); i++) await sleep(500);
    if (!hasDevtoolsSocket(serial)) throw new Error('Chrome のデバッグ口が開きません。端末で Chrome を一度開いてから、もう一度実行してください');
  }

  for (const f of currentForwards()) {
    if (f.serial !== serial) adb(['forward', '--remove', `tcp:${CDP_PORT}`], { serial: f.serial });
  }
  adb(['forward', `tcp:${CDP_PORT}`, `localabstract:${SOCKET}`], { serial });

  let version;
  try {
    version = await fetchVersion();
  } catch (e) {
    throw new Error(`${CDP_URL} につながりません (${e.message})。PC 側でポート ${CDP_PORT} をほかのプログラムが使っていないか確かめてください`);
  }
  // 同じ名前のデバッグ口を Chrome 以外(Chrome Beta など)が開いていることがあるので、つながった先を確かめる
  if (version['Android-Package'] !== CHROME) {
    adb(['forward', '--remove', `tcp:${CDP_PORT}`], { serial });
    throw new Error(`つながった先が ${CHROME} ではありません (${version['Android-Package'] ?? '不明'})。ほかの Chromium 系ブラウザを閉じてから、もう一度実行してください`);
  }
  const model = adb(['shell', 'getprop', 'ro.product.model'], { serial }).trim();
  const release = adb(['shell', 'getprop', 'ro.build.version.release'], { serial }).trim();
  console.log(`🔌 端末 ${serial} (${model} / Android ${release}) の ${version.Browser} を ${CDP_URL} につなぎました`);
  return { serial, version };
}

/**
 * spec が既定のコンテキスト(普段のプロファイル)に触れていないか、実行前に確かめる。
 * 実行時に止める仕組み(browser を包んで contexts() を隠す)にしないのは、Playwright の内部が
 * browser オブジェクトをそのまま使う前提で、包むと壊れうるため
 */
function checkSpecs(dir) {
  const offenders = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(ts|js|mjs)$/.test(e.name) && /\bcontexts\s*\(\s*\)|connectOverCDP\s*\(/.test(fs.readFileSync(p, 'utf8'))) offenders.push(path.relative(ROOT, p));
    }
  };
  walk(dir);
  if (offenders.length) {
    throw new Error(
      `次の spec が browser.contexts() か connectOverCDP を使っています。普段使いの Chrome のタブ・Cookie に触れるので実行しません。\n` +
        `   page / context フィクスチャ(分離コンテキスト)だけを使ってください:\n${offenders.map((o) => `  ${o}`).join('\n')}`,
    );
  }
}

const [command, ...rest] = process.argv.slice(2);

try {
  switch (command) {
    case 'connect': {
      const args = [...rest];
      await connect(takeOption(args, '--device'));
      break;
    }
    case 'disconnect': {
      const forwards = currentForwards();
      for (const f of forwards) adb(['forward', '--remove', `tcp:${CDP_PORT}`], { serial: f.serial });
      console.log(forwards.length ? `🔌 ${forwards.map((f) => f.serial).join(', ')} の転送を外しました` : '転送はありませんでした');
      break;
    }
    case 'test': {
      const args = [...rest];
      const device = takeOption(args, '--device');
      const target = args.shift();
      if (!target || target.startsWith('--')) {
        fail('対象スラッグを指定してください。例: npm run test:android-web -- android-web-example-com\n   (全対象をまとめて実行する手段はありません。別案件の spec を取り違えて走らせないため)');
      }
      if (!/^android-web-[a-z0-9]+(-[a-z0-9]+)*$/.test(target)) fail(`Android Chrome の対象スラッグではありません: ${target}(例: android-web-example-com)`);
      const dir = path.join(SPEC_ROOT, target);
      if (!fs.existsSync(dir)) fail(`spec のフォルダがありません: ${path.relative(ROOT, dir)}`);
      checkSpecs(dir);

      const { serial } = await connect(device);
      console.log(`▶ 対象 ${target} / 端末 ${serial}`);
      const cli = path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js');
      const r = spawnSync(process.execPath, [cli, 'test', '-c', CONFIG, ...args], {
        cwd: ROOT,
        stdio: 'inherit',
        env: { ...process.env, QA_ANDROID_WEB_TARGET: target, QA_ANDROID_WEB_CDP: CDP_URL, QA_ANDROID_SERIAL: serial },
      });
      process.exit(r.status ?? 1);
    }
    default:
      fail(`使い方: node scripts/android-web.mjs <connect|disconnect|test> ...(受け取った値: ${command ?? '(なし)'})`);
  }
} catch (e) {
  fail(e.message);
}
