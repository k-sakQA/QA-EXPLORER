import { defineConfig } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

/*
 * Android 端末の Chrome で動かす spec の実行設定。直接使わず npm run test:android-web -- <target-slug> から使う
 * (scripts/android-web.mjs が端末を決めて Chrome につなぎ、対象スラッグと接続先を環境変数で渡す)。
 */
const target = process.env.QA_ANDROID_WEB_TARGET;
if (!target) throw new Error('npm run test:android-web -- <target-slug> から実行してください');

const AUTH_FILE = path.resolve(__dirname, 'storage', process.env.QA_AUTH_FILE ?? 'auth.json');

export default defineConfig({
  testDir: path.join('tests', 'generated', 'android-web', target),
  testMatch: '**/*.android-web.spec.ts',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  // 端末の Chrome は1つなので、並列にすると別のテストのタブと取り合う
  workers: 1,
  reporter: [['list'], ['html', { outputFolder: 'playwright-report-android-web', open: 'never' }]],
  outputDir: 'test-results-android-web',
  // 実機は PC のブラウザより遅いので、Web 版の既定(30秒)より長くする
  timeout: 60_000,

  use: {
    ...(fs.existsSync(AUTH_FILE) ? { storageState: AUTH_FILE } : {}),
    baseURL: process.env.QA_BASE_URL,
    // 画面の大きさは端末に任せる。値を入れると Chrome がウィンドウの大きさを変えようとして、
    // Android では「Window state or bounds cannot be changed」で新しいタブを開けない(実機で確認)
    viewport: null,
    // 失敗時のスクショとトレースは tests/support/android-web.ts がこのテストのタブだけから取る。
    // ここで on にすると、Playwright は接続中の Chrome の全タブ(普段のタブを含む)を撮る
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
});
