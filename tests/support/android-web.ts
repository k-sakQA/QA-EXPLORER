// Android 端末の Chrome で spec を動かすためのフィクスチャ。spec は '@playwright/test' ではなくここから import する。
//
//   import { test, expect } from '../../../support/android-web';
//
// browser を CDP 接続に差し替える。context / page は Playwright 標準のものが browser.newContext() で作るので、
// 普段のタブ・Cookie・履歴と切り離された分離コンテキストの中で動く(実機で確認: Cookie は普段のプロファイルに漏れず、
// 閉じると開いたタブも消える)。storageState・baseURL は Web 版と同じに効く。
import { test as base, chromium } from '@playwright/test';

export { expect } from '@playwright/test';

export const test = base.extend({
  browser: [
    async ({}, use) => {
      const endpoint = process.env.QA_ANDROID_WEB_CDP;
      if (!endpoint) {
        throw new Error('端末の Chrome の接続先がありません。npm run test:android-web -- <target-slug> から実行してください');
      }
      const browser = await chromium.connectOverCDP(endpoint);
      await use(browser);
      // CDP でつないだ browser の close() は切断だけで、端末の Chrome と普段のタブは残る(実機で確認)
      await browser.close();
    },
    { scope: 'worker' },
  ],

  // 失敗時のスクショとトレースは、設定(screenshot / trace)ではなくここで、このテストのコンテキストだけから取る。
  // 設定のほうは「接続中のブラウザの全ページ・全コンテキスト」を対象にするので、CDP でつないだ普段使いの Chrome では
  // 普段のタブまで撮ってしまう(playwright の _allPages() / _allContexts()。実機で3枚撮られたのを確認)
  context: async ({ context }, use, testInfo) => {
    await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
    await use(context);
    if (testInfo.status === testInfo.expectedStatus) {
      await context.tracing.stop();
      return;
    }
    for (const [i, page] of context.pages().entries()) {
      const file = testInfo.outputPath(`test-failed-${i + 1}.png`);
      try {
        await page.screenshot({ path: file, timeout: 5000 });
        testInfo.attachments.push({ name: 'screenshot', path: file, contentType: 'image/png' });
      } catch {
        // ページが閉じていたら撮らない(失敗の原因はテスト本体のエラーに出ている)
      }
    }
    const trace = testInfo.outputPath('trace.zip');
    await context.tracing.stop({ path: trace });
    testInfo.attachments.push({ name: 'trace', path: trace, contentType: 'application/zip' });
  },
});
