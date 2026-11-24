/**
 * 試験用アカウントと標準データの読み出し。内容は初期化スクリプト（setup/seed.ts）が毎回作り直して
 * tests/e2e/.state/accounts.json（git 管理外）に書く。パスワード・TOTP の秘密は本物ではなく、実行ごとに乱数で作る。
 */
import { readFileSync } from 'node:fs';
import { STATE_FILE } from './env.js';

export type AccountKey =
  | 'admin' // 管理者（TOTP 登録済み）
  | 'adminFresh' // 管理者（初期パスワード・登録コードあり。TOTP 未登録。TC-201 用）
  | 'memberA' // 担当者 A
  | 'memberB' // 担当者 B
  | 'viewer' // 閲覧者
  | 'outsider' // どのプロジェクトにも入っていない担当者
  | 'disabled'; // 無効化済み

export interface Account {
  key: AccountKey;
  loginId: string;
  displayName: string;
  role: 'admin' | 'member' | 'viewer';
  password: string;
  /** TOTP の秘密（16進。登録済みの管理者だけ）。 */
  totpSecretHex?: string;
  /** 第二要素の登録コード（平文。adminFresh だけ。24時間・一回限り）。 */
  enrollmentCode?: string;
  /** adminFresh だけ true（初回ログインでパスワード変更を強制される）。 */
  mustChangePassword: boolean;
}

export interface SeedState {
  createdAt: string;
  accounts: Record<AccountKey, Account>;
  projects: { main: ProjectRef; second: ProjectRef; gantt: ProjectRef };
  /** ガント用プロジェクトのタスク（TC-238・239 の下準備）。 */
  ganttTasks: {
    id: string;
    name: string;
    plannedStartDate: string | null;
    plannedEndDate: string | null;
  }[];
}

export interface ProjectRef {
  id: string;
  name: string;
}

export function loadState(): SeedState {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8')) as SeedState;
  } catch {
    throw new Error('試験用データがありません。先に `pnpm e2e:setup` を実行してください');
  }
}
