/**
 * Argon2id のパラメータ（詳細設計_データ 2.12(8)：64 MiB・反復 3・並列 1・塩 16 バイト・出力 32 バイト）。
 * 開発用 seed とアプリで同じ値を使う。
 */
export interface Argon2Params {
  // Algorithm.Argon2id（const enum は verbatimModuleSyntax では参照できないため値で書く）
  readonly algorithm: 2;
  /** KiB。 */
  readonly memoryCost: number;
  readonly timeCost: number;
  readonly parallelism: number;
  readonly outputLen: number;
}

export const ARGON2_OPTIONS: Argon2Params = {
  algorithm: 2,
  memoryCost: 65_536,
  timeCost: 3,
  parallelism: 1,
  outputLen: 32,
};
