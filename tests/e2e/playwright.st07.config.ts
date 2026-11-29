/**
 * ST-07 専用の設定：playwright.config.ts と同じで、st07 の spec だけを対象にする。
 * st07 の spec は、この設定が立てる印（E2E_DEDICATED=st07）と ST07_OUT の両方があるときだけ動く（RVF-066）。
 */
import base from './playwright.config.js';

process.env['E2E_DEDICATED'] = 'st07';

export default {
  ...base,
  testIgnore: [],
  testMatch: 'st07-widths.spec.ts',
};
