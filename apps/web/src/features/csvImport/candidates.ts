/**
 * 担当者の対応付けの「候補」（設計 7.13.4）。サーバーは候補を返さないため、画面が名簿から計算する。
 * 空白・全角半角（NFKC）・英字の大小を無視して、一致または部分一致する登録ユーザーを候補にする。
 */
export function normalizeName(name: string): string {
  return name.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

export interface UserOption {
  id: string;
  displayName: string;
}

export function suggestCandidates<T extends UserOption>(
  sourceName: string,
  users: readonly T[],
): T[] {
  const source = normalizeName(sourceName);
  if (!source) return [];
  return users.filter((u) => {
    const name = normalizeName(u.displayName);
    return name !== '' && (name.includes(source) || source.includes(name));
  });
}
