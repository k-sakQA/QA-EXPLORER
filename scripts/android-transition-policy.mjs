// アプリ間遷移の許可リストと、mobile-mcp の各ツールを前面のアプリに応じて止めるかどうかの判定。
// scripts/android-transition.mjs(記録の作成・削除)と scripts/guard-android.mjs(PreToolUse フック)から使う。
//
// 許可リストは探索の開始時に人の指示(起動引数)から作り、終了時に消す。記録が無い端末には何もしない
// (従来どおり、手順書の規則だけで動く)。記録がある端末では、手順書の規則をフックで強制する。
// 手順書だけに頼らないのは、許可するアプリが増えると「対象外の画面を撮らない」を破りやすくなるため。
//
// 判定は「ツールを呼ぶ直前に前面のアプリを読む」ので、読んでから撮るまでの間に画面が切り替わる隙間は残る。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ROOT, adbPath } from './android-common.mjs';

export const TRANSITION_DIR = path.join(ROOT, '.android-state', 'transitions');
export const CHROME = 'com.android.chrome';

/**
 * 許可したアプリとの関わり方。
 *   handoff … 前面のパッケージ名を見るだけ(人が操作する。決済・認証アプリの既定)
 *   observe … 要素一覧を読む。撮らない・操作しない
 *   operate … 要素を読み、操作し、撮る
 */
export const MODES = ['handoff', 'observe', 'operate'];

/**
 * 遷移の途中に OS が出す画面(アプリの選択・権限ダイアログ)。要素は読んでよいが、押さない・撮らない。
 * 権限ダイアログは許可・拒否のどちらも端末の設定を変え、アプリの選択の「常に」は既定アプリを変えるため
 */
export const SYSTEM_TRANSIT = ['android', 'com.android.intentresolver', 'com.google.android.permissioncontroller', 'com.android.permissioncontroller'];

const PACKAGE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** `pkg[:mode],pkg[:mode]` → { pkg: mode }。関わり方を省いたら handoff */
export function parseAllow(text) {
  const allow = {};
  for (const item of (text ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const [pkg, mode = 'handoff', extra] = item.split(':');
    if (extra !== undefined || !PACKAGE.test(pkg)) throw new Error(`許可するアプリの書き方が正しくありません: ${item}(例: com.example.pay:handoff)`);
    if (!MODES.includes(mode)) throw new Error(`関わり方は ${MODES.join(' / ')} のどれかです: ${item}`);
    allow[pkg] = mode;
  }
  return allow;
}

export function parseHosts(text) {
  const hosts = (text ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const h of hosts) if (!HOST.test(h)) throw new Error(`ホスト名として正しくありません: ${h}(スキームやパスは付けない)`);
  return hosts;
}

// 無線 adb の端末ID(192.168.0.5:5555 など)に含まれる ':' は Windows のファイル名に使えないので置き換える
export const transitionFile = (serial) => path.join(TRANSITION_DIR, `${serial.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);

export function loadSession(serial) {
  if (!serial) return null;
  try {
    return JSON.parse(fs.readFileSync(transitionFile(serial), 'utf8'));
  } catch {
    return null;
  }
}

/** 前面のアプリのパッケージ名。読めなければ null(呼び出し側は止める方に倒す) */
export function readForeground(serial) {
  const r = spawnSync(adbPath(), ['-s', serial, 'shell', 'dumpsys', 'activity', 'activities'], { encoding: 'utf8', timeout: 5000 });
  if (r.status !== 0 || !r.stdout) return null;
  const m = /topResumedActivity=ActivityRecord\{\S+ u\d+ ([A-Za-z0-9_.]+)\//.exec(r.stdout) ?? /ResumedActivity: ActivityRecord\{\S+ u\d+ ([A-Za-z0-9_.]+)\//.exec(r.stdout);
  return m?.[1] ?? null;
}

// ツールの分類。ここに無い mobile-mcp のツールは判定しない(クラウド系は settings.json で禁止済み)
const ALWAYS = ['mobile_get_foreground_app', 'mobile_list_available_devices', 'mobile_get_screen_size', 'mobile_get_orientation', 'mobile_list_apps', 'mobile_list_crashes', 'mobile_get_crash'];
const CAPTURE = ['mobile_take_screenshot', 'mobile_save_screenshot', 'mobile_start_screen_recording'];
const READ = ['mobile_list_elements_on_screen'];
const INPUT = [
  'mobile_click_on_screen_at_coordinates',
  'mobile_double_tap_on_screen',
  'mobile_long_press_on_screen_at_coordinates',
  'mobile_drag_on_screen',
  'mobile_swipe_on_screen',
  'mobile_type_keys',
  'mobile_fill_text',
  'mobile_press_button',
];
const APP = ['mobile_launch_app', 'mobile_terminate_app'];
// アプリの切り替えを含むバッチは止める。切り替えの後の手順が、切り替え前の前面のアプリで判定されてしまうため
const SWITCHERS = [...APP, 'mobile_open_url', 'mobile_press_button'];

/**
 * 前面のアプリに対して、どこまで関わってよいか。
 * Chrome 版(mode=android-web)では Chrome 自体も「読むだけ」。分離タブは撮影禁止の画面で何も写らず、
 * 普段のタブは持ち主のものなので、撮らない・押さない。読むのはアドレスバー(どのタブが前面か)を確かめるため
 */
function levelOf(session, fg) {
  if (!fg) return 'unknown';
  if (session.mode === 'android' && fg === session.origin) return 'operate';
  if (session.mode === 'android-web' && fg === CHROME) return 'observe';
  if (session.allow?.[fg]) return session.allow[fg];
  if (SYSTEM_TRANSIT.includes(fg)) return 'observe';
  return 'none';
}

const RANK = { none: 0, unknown: 0, handoff: 1, observe: 2, operate: 3 };

/**
 * 前面が切り替わってから撮影を許すまでの時間。アプリを起動した直後のスクショには、切り替えのアニメーション中の
 * 直前のアプリの画面が写る(実機で確認: 電卓の起動直後に、直前の Chrome の画面が縮んでいく途中が写った)。
 * 前面のアプリ名はアニメーションより先に切り替わるので、前面の判定だけでは防げない
 */
export const CAPTURE_SETTLE_MS = 1500;

/**
 * 前面のアプリを、最初に見た時刻とともに記録に残し、その前面が続いている時間を返す。
 * フックが呼ばれた時点でしか見ないので、実際に切り替わった時刻より遅く数える(止める方に倒れる)
 */
export function trackForeground(serial, session, fg, now = Date.now()) {
  const last = session.foreground;
  if (last?.pkg === fg) return now - last.since;
  session.foreground = { pkg: fg, since: now };
  try {
    fs.writeFileSync(transitionFile(serial), JSON.stringify(session, null, 2));
  } catch {
    // 書けなくても判定は続ける(次の呼び出しでまた「切り替わった直後」と数えるだけ)
  }
  return 0;
}

/** ツール1つの判定。null は「止めない」、それ以外は { decision, reason }。stableMs は前面が続いている時間 */
export function decide(session, tool, args, fg, stableMs = Infinity) {
  if (!session || ALWAYS.includes(tool)) return null;
  const level = levelOf(session, fg);
  const where = fg ? `前面は ${fg}(${level === 'none' ? '許可していないアプリ' : `関わり方 ${level}`})` : '前面のアプリを読めませんでした';
  const deny = (what) => ({ decision: 'deny', reason: `${what}。${where}。前面のアプリが許可した範囲か、mobile_get_foreground_app で確かめてください` });

  if (CAPTURE.includes(tool)) {
    if (RANK[level] < RANK.operate) return deny('この画面は撮れません(撮影は関わり方 operate のアプリと、ネイティブ版の対象アプリだけ)');
    if (stableMs < CAPTURE_SETTLE_MS) {
      return { decision: 'deny', reason: `前面が ${fg} に切り替わった直後なので撮りません(切り替えのアニメーションに直前のアプリの画面が写るため)。mobile_list_elements_on_screen で画面が落ち着いたことを確かめてから撮り直してください` };
    }
    return null;
  }
  if (READ.includes(tool)) return RANK[level] >= RANK.observe ? null : deny('この画面の要素は読めません(許可していないアプリ、または handoff のアプリ)');
  if (INPUT.includes(tool)) return RANK[level] >= RANK.operate ? null : deny('この画面は操作できません(操作は関わり方 operate のアプリと、ネイティブ版の対象アプリだけ)');
  if (tool === 'mobile_open_url') {
    // Chrome 版では普段のプロファイルの通常タブで開くので使わない(ページは Playwright の分離タブで開く)
    return session.mode === 'android-web' ? { decision: 'deny', reason: 'Chrome 版では mobile_open_url を使いません(普段のプロファイルのタブで開くため)。ページは Playwright の分離タブで開いてください' } : null;
  }
  if (APP.includes(tool)) {
    const pkg = args?.packageName;
    if (tool === 'mobile_launch_app' && pkg === session.origin) return null; // 起点に戻るのはいつでもよい
    if (tool === 'mobile_terminate_app' && pkg === session.origin && session.mode === 'android') return null;
    const mode = session.allow?.[pkg];
    if (mode && RANK[mode] >= RANK.observe) return null;
    return { decision: 'deny', reason: `${pkg} は起動・終了できません(許可していないか、関わり方が handoff のアプリ。handoff のアプリは人が操作します)` };
  }
  return null;
}

/** mobile_batch_commands の判定。各手順を、バッチを始める時点の前面のアプリで判定する */
export function decideBatch(session, steps, fg, stableMs = Infinity) {
  if (!session) return null;
  const names = steps.map((s) => s?.name);
  if (names.some((n) => SWITCHERS.includes(n)) && names.length > 1) {
    return { decision: 'deny', reason: 'アプリの切り替え(起動・終了・URL・ボタン)はバッチに入れず、単独で呼んでください。切り替えの後の手順を、切り替え前の前面のアプリで判定してしまうため' };
  }
  for (const s of steps) {
    const hit = decide(session, s?.name, s?.arguments, fg, stableMs);
    if (hit) return hit;
  }
  return null;
}
