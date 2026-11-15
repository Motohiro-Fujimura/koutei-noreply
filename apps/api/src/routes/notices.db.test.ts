/**
 * お知らせ API（API 4.7 #8・#54〜#56）の結合試験。試験用 DB に対して実際のアプリを呼ぶ。
 * 各試験の前に、この試験の管理者が作ったお知らせだけを消して始める（他のファイルの行には触れない。RV2-006。
 * 表示中のお知らせは #8 に全件出るため、ファイルは直列に実行し、各ファイルは自分の行を後始末する）。
 * 実行：pnpm --filter @app/api test:db
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  activeNoticesResponseSchema,
  noticeListResponseSchema,
  noticeWithWarningsSchema,
  toJstIso,
} from '@app/shared';
import { call, createTestApp, createUser, login, type TestApp } from '../test-support/db-app.js';
import { api, expectProblem, newAdmin, type Actor } from '../test-support/api.js';

let t: TestApp;
let admin: Actor;

beforeAll(async () => {
  t = await createTestApp();
  admin = await newAdmin(t);
});
afterAll(async () => {
  await t.owner.notice.deleteMany({ where: { createdById: admin.user.id } });
  await t.close();
});
beforeEach(async () => {
  await t.owner.notice.deleteMany({ where: { createdById: admin.user.id } });
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (offsetMs: number): string => new Date(Date.now() + offsetMs).toISOString();

/** 日本時間の「n 日後の hh:mm」を、`+09:00` 付きの日時文字列にする。 */
function jstAhead(days: number, hhmm: string): string {
  const d = new Date(Date.now() + days * DAY + 9 * HOUR);
  return `${d.toISOString().slice(0, 10)}T${hhmm}:00+09:00`;
}

const valid = (extra: Record<string, unknown> = {}) => ({
  body: '11/20 夜にシステムを更新します',
  displayFrom: at(-HOUR),
  displayUntil: at(DAY),
  ...extra,
});

const publicActive = () => call(t, { method: 'GET', url: '/api/v1/notices/active', origin: false });

async function createNotice(extra: Record<string, unknown> = {}) {
  const r = await api(t, 'POST', '/notices', admin.l, valid(extra));
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return noticeWithWarningsSchema.parse(r.body);
}

describe('#8 GET /notices/active（認証なし）', () => {
  it('ログインしていなくても、表示期間内のお知らせだけが返る（開始前・終了後は出ない）', async () => {
    const now = await createNotice({ body: '表示中' });
    await createNotice({ body: '開始前', displayFrom: at(HOUR), displayUntil: at(2 * HOUR) });
    await createNotice({ body: '終了後', displayFrom: at(-2 * HOUR), displayUntil: at(-HOUR) });

    const r = await publicActive();
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const list = activeNoticesResponseSchema.parse(r.body);
    expect(list.items.map((n) => n.body)).toEqual(['表示中']);
    expect(list.items[0]?.id).toBe(now.notice.id);
    expect(r.headers['cache-control']).toBe('no-store');
  });

  it('登録者・版などは返さない（本文・表示期間・停止予定だけ）。表示開始の新しい順。複数返る', async () => {
    await createNotice({ body: '古い', displayFrom: at(-3 * HOUR) });
    await createNotice({
      body: '新しい',
      displayFrom: at(-HOUR),
      maintenanceStart: jstAhead(10, '22:00'),
      maintenanceEnd: jstAhead(11, '02:00'),
    });
    const r = await publicActive();
    expect(r.body.items.map((n: { body: string }) => n.body)).toEqual(['新しい', '古い']);
    expect(Object.keys(r.body.items[0]).sort()).toEqual([
      'body',
      'displayFrom',
      'displayUntil',
      'id',
      'maintenanceEnd',
      'maintenanceStart',
    ]);
    expect(r.body.items[0].maintenanceStart).toMatch(/\+09:00$/);
    expect(r.body.items[1].maintenanceStart).toBeNull();
  });

  it('表示期間の境界：終了時刻を過ぎると出なくなる（開始 ≤ 現在 < 終了）', async () => {
    await createNotice({ body: '短い', displayFrom: at(-HOUR), displayUntil: at(600) });
    expect((await publicActive()).body.items).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect((await publicActive()).body.items).toHaveLength(0);
  });

  it('セッション・CSRF がなくても、壊れた Cookie があっても 200。操作に数えない（最後の操作の日時を更新しない）', async () => {
    await createNotice();
    const u = await createUser(t);
    const l = await login(t, u);
    const before = await t.owner.session.findFirstOrThrow({ where: { userId: u.id } });
    const withSession = await call(t, {
      method: 'GET',
      url: '/api/v1/notices/active',
      sid: l.sid,
      origin: false,
    });
    expect(withSession.status).toBe(200);
    const broken = await call(t, {
      method: 'GET',
      url: '/api/v1/notices/active',
      sid: 'x'.repeat(43),
    });
    expect(broken.status).toBe(200);
    const after = await t.owner.session.findFirstOrThrow({ where: { userId: u.id } });
    expect(after.lastActivityAt.getTime()).toBe(before.lastActivityAt.getTime());
  });

  it('制限状態（初期パスワードのまま）のセッションでも、保守中でも応答する', async () => {
    await createNotice();
    const u = await createUser(t, { mustChangePassword: true });
    const l = await login(t, u);
    expect(
      (await call(t, { method: 'GET', url: '/api/v1/notices/active', sid: l.sid })).status,
    ).toBe(200);

    const maint = await createTestApp({ configOverrides: { MAINTENANCE_MODE: 'true' } });
    try {
      expect(
        (await call(maint, { method: 'GET', url: '/api/v1/notices/active', origin: false })).status,
      ).toBe(200);
      expectProblem(
        await call(maint, { method: 'GET', url: '/api/v1/settings', sid: l.sid }),
        503,
        'MAINTENANCE',
      );
    } finally {
      await maint.close();
    }
  });

  it('お知らせがなければ空の一覧', async () => {
    expect((await publicActive()).body).toEqual({ items: [] });
  });
});

describe('#55 POST /notices', () => {
  it('登録できる：201・Notice の形・登録者・警告なし・監査ログ。日時は日本時間で返る', async () => {
    const r = await createNotice({ body: '改行を\n含む本文' });
    expect(r.warnings).toEqual([]);
    expect(r.notice).toMatchObject({
      body: '改行を\n含む本文',
      version: 1,
      createdBy: { id: admin.user.id, displayName: admin.user.displayName },
    });
    expect(r.notice.displayFrom).toMatch(/\+09:00$/);
    expect(r.notice.maintenanceStart).toBeNull();
    const a = await t.owner.auditLog.findMany({
      where: { action: 'notice.create', targetId: r.notice.id },
    });
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ targetType: 'notice', actorUserId: admin.user.id });
  });

  it('本文：1000文字は可、1001文字・空は 400。表示期間の必須・形式・前後の誤りは項目つきの 400', async () => {
    expect(
      (await api(t, 'POST', '/notices', admin.l, valid({ body: 'あ'.repeat(1000) }))).status,
    ).toBe(201);
    const long = await api(t, 'POST', '/notices', admin.l, valid({ body: 'あ'.repeat(1001) }));
    expectProblem(long, 400, 'VALIDATION_FAILED');
    expect(long.body.errors[0]).toMatchObject({ field: 'body', code: 'TOO_LONG' });
    expect(
      (await api(t, 'POST', '/notices', admin.l, valid({ body: '  ' }))).body.errors[0].code,
    ).toBe('REQUIRED');

    const missing = await api(t, 'POST', '/notices', admin.l, { body: 'x' });
    expect(
      missing.body.errors
        .map((e: { field: string; code: string }) => `${e.field}:${e.code}`)
        .sort(),
    ).toEqual(['displayFrom:REQUIRED', 'displayUntil:REQUIRED']);
    const bad = await api(
      t,
      'POST',
      '/notices',
      admin.l,
      valid({ displayFrom: '2026-13-01T00:00:00+09:00' }),
    );
    expect(bad.body.errors[0]).toMatchObject({ field: 'displayFrom', code: 'INVALID_FORMAT' });
    const noOffset = await api(
      t,
      'POST',
      '/notices',
      admin.l,
      valid({ displayFrom: '2026-11-20T10:00:00' }),
    );
    expect(noOffset.body.errors[0]).toMatchObject({ field: 'displayFrom', code: 'INVALID_FORMAT' });
    const range = await api(
      t,
      'POST',
      '/notices',
      admin.l,
      valid({ displayUntil: '2100-01-01T00:00:00+09:00' }),
    );
    expect(range.body.errors[0]).toMatchObject({ field: 'displayUntil', code: 'OUT_OF_RANGE' });
    expect((await api(t, 'POST', '/notices', admin.l, valid({ foo: 1 }))).body.errors[0].code).toBe(
      'UNKNOWN_FIELD',
    );
  });

  it('表示期間は 開始 < 終了（同時刻・逆転は DATETIME_ORDER）。任意のオフセットと Z を受け付ける', async () => {
    const same = at(DAY);
    const r = await api(
      t,
      'POST',
      '/notices',
      admin.l,
      valid({ displayFrom: same, displayUntil: same }),
    );
    expectProblem(r, 400, 'VALIDATION_FAILED');
    expect(r.body.errors).toEqual([
      expect.objectContaining({ field: 'displayUntil', code: 'DATETIME_ORDER' }),
    ]);
    expect(
      (
        await api(
          t,
          'POST',
          '/notices',
          admin.l,
          valid({ displayFrom: at(2 * DAY), displayUntil: at(DAY) }),
        )
      ).status,
    ).toBe(400);
    const ok = await api(
      t,
      'POST',
      '/notices',
      admin.l,
      valid({ displayFrom: '2026-11-20T01:00:00Z', displayUntil: '2026-11-20T12:00:00-05:00' }),
    );
    expect(ok.status).toBe(201);
    expect(ok.body.notice.displayFrom).toBe('2026-11-20T10:00:00+09:00');
    expect(ok.body.notice.displayUntil).toBe('2026-11-21T02:00:00+09:00');
  });

  it('停止予定：両方あるか両方ない。終了は開始より後', async () => {
    const onlyStart = await api(
      t,
      'POST',
      '/notices',
      admin.l,
      valid({ maintenanceStart: jstAhead(10, '22:00') }),
    );
    expect(onlyStart.body.errors).toEqual([
      expect.objectContaining({ field: 'maintenanceEnd', code: 'REQUIRED' }),
    ]);
    const onlyEnd = await api(
      t,
      'POST',
      '/notices',
      admin.l,
      valid({ maintenanceEnd: jstAhead(10, '23:00') }),
    );
    expect(onlyEnd.body.errors).toEqual([
      expect.objectContaining({ field: 'maintenanceStart', code: 'REQUIRED' }),
    ]);
    const reversed = await api(
      t,
      'POST',
      '/notices',
      admin.l,
      valid({ maintenanceStart: jstAhead(11, '02:00'), maintenanceEnd: jstAhead(10, '22:00') }),
    );
    expect(reversed.body.errors).toEqual([
      expect.objectContaining({ field: 'maintenanceEnd', code: 'DATETIME_ORDER' }),
    ]);
    const nulls = await api(
      t,
      'POST',
      '/notices',
      admin.l,
      valid({ maintenanceStart: null, maintenanceEnd: null }),
    );
    expect(nulls.status).toBe(201);
  });

  it('警告（保存はする）：3日未満は MAINTENANCE_SHORT_NOTICE、保守時間帯の外は MAINTENANCE_OUTSIDE_WINDOW、両方なら2件', async () => {
    // 10日後の 22:00〜翌 02:00（警告なし）
    const none = await createNotice({
      maintenanceStart: jstAhead(10, '22:00'),
      maintenanceEnd: jstAhead(11, '02:00'),
    });
    expect(none.warnings).toEqual([]);

    const short = await createNotice({
      maintenanceStart: jstAhead(1, '22:00'),
      maintenanceEnd: jstAhead(2, '02:00'),
    });
    expect(short.warnings.map((w) => w.code)).toEqual(['MAINTENANCE_SHORT_NOTICE']);
    expect(short.warnings[0]?.message).toContain('3日未満');

    const outside = await createNotice({
      maintenanceStart: jstAhead(10, '10:00'),
      maintenanceEnd: jstAhead(10, '12:00'),
    });
    expect(outside.warnings.map((w) => w.code)).toEqual(['MAINTENANCE_OUTSIDE_WINDOW']);

    const both = await createNotice({
      maintenanceStart: jstAhead(1, '10:00'),
      maintenanceEnd: jstAhead(1, '12:00'),
    });
    expect(both.warnings.map((w) => w.code)).toEqual([
      'MAINTENANCE_SHORT_NOTICE',
      'MAINTENANCE_OUTSIDE_WINDOW',
    ]);
    // 警告があっても保存されている
    expect(await t.owner.notice.count({ where: { createdById: admin.user.id } })).toBe(4);
  });
});

describe('#54 GET /notices', () => {
  it('新しい順・total・limit・offset。管理用の項目（登録者・版）を含む', async () => {
    const a = await createNotice({ body: 'A' });
    const b = await createNotice({ body: 'B' });
    const c = await createNotice({ body: 'C' });
    const r = await api(t, 'GET', '/notices', admin.l);
    const list = noticeListResponseSchema.parse(r.body);
    expect(list).toMatchObject({ total: 3, limit: 50, offset: 0 });
    expect(list.items.map((n) => n.id)).toEqual([c.notice.id, b.notice.id, a.notice.id]);
    expect(list.items[0]?.createdBy.id).toBe(admin.user.id);

    const page = noticeListResponseSchema.parse(
      (await api(t, 'GET', '/notices?limit=1&offset=1', admin.l)).body,
    );
    expect(page).toMatchObject({ total: 3, limit: 1, offset: 1 });
    expect(page.items.map((n) => n.id)).toEqual([b.notice.id]);
    expect((await api(t, 'GET', '/notices?offset=5', admin.l)).body.items).toEqual([]);
  });

  it('終了したお知らせ・予約中も一覧に出る（管理用）。limit は 1〜200、offset は 0 以上', async () => {
    await createNotice({ displayFrom: at(-2 * HOUR), displayUntil: at(-HOUR) });
    await createNotice({ displayFrom: at(HOUR), displayUntil: at(2 * HOUR) });
    expect((await api(t, 'GET', '/notices', admin.l)).body.total).toBe(2);
    expect((await api(t, 'GET', '/notices?limit=200', admin.l)).status).toBe(200);
    for (const q of ['limit=0', 'limit=201', 'limit=abc', 'offset=-1', 'x=1']) {
      expectProblem(await api(t, 'GET', `/notices?${q}`, admin.l), 400, 'VALIDATION_FAILED');
    }
  });
});

describe('#56 PATCH /notices/{id}', () => {
  it('本文・表示期間を変更できる。版が上がり、監査ログに変更した項目が残る', async () => {
    const { notice } = await createNotice();
    const r = await api(t, 'PATCH', `/notices/${notice.id}`, admin.l, {
      version: 1,
      body: '更新後',
      displayUntil: at(2 * DAY),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const result = noticeWithWarningsSchema.parse(r.body);
    expect(result.notice).toMatchObject({ body: '更新後', version: 2 });
    expect(result.warnings).toEqual([]);
    const a = await t.owner.auditLog.findMany({
      where: { action: 'notice.update', targetId: notice.id },
    });
    expect(a[0]?.detail).toEqual({ fields: ['body', 'displayUntil'], body: '更新後' });
  });

  it('表示を終わらせる（displayUntil を現在にする）と、帯に出なくなる', async () => {
    const { notice } = await createNotice();
    expect((await publicActive()).body.items).toHaveLength(1);
    const r = await api(t, 'PATCH', `/notices/${notice.id}`, admin.l, {
      version: 1,
      displayUntil: at(0),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await publicActive()).body.items).toHaveLength(0);
    expect((await api(t, 'GET', '/notices', admin.l)).body.total).toBe(1); // 一覧には残る（削除の操作はない）
  });

  it('保存済みの値と合わせて前後を検査する（終了だけ開始より前にする → DATETIME_ORDER）。停止予定は null で両方消せる', async () => {
    const { notice } = await createNotice({
      maintenanceStart: jstAhead(10, '22:00'),
      maintenanceEnd: jstAhead(11, '02:00'),
    });
    const bad = await api(t, 'PATCH', `/notices/${notice.id}`, admin.l, {
      version: 1,
      displayUntil: at(-2 * HOUR),
    });
    expectProblem(bad, 400, 'VALIDATION_FAILED');
    expect(bad.body.errors[0]).toMatchObject({ field: 'displayUntil', code: 'DATETIME_ORDER' });
    const badM = await api(t, 'PATCH', `/notices/${notice.id}`, admin.l, {
      version: 1,
      maintenanceEnd: jstAhead(9, '22:00'),
    });
    expect(badM.body.errors[0]).toMatchObject({ field: 'maintenanceEnd', code: 'DATETIME_ORDER' });
    const half = await api(t, 'PATCH', `/notices/${notice.id}`, admin.l, {
      version: 1,
      maintenanceStart: null,
    });
    expect(half.body.errors[0]).toMatchObject({ field: 'maintenanceStart', code: 'REQUIRED' });

    const cleared = await api(t, 'PATCH', `/notices/${notice.id}`, admin.l, {
      version: 1,
      maintenanceStart: null,
      maintenanceEnd: null,
    });
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200);
    expect(cleared.body.notice).toMatchObject({
      maintenanceStart: null,
      maintenanceEnd: null,
      version: 2,
    });
    expect(cleared.body.warnings).toEqual([]);
  });

  it('停止予定を変えたときだけ警告を返す（表示期間だけの変更では返さない）', async () => {
    const { notice } = await createNotice();
    const m = await api(t, 'PATCH', `/notices/${notice.id}`, admin.l, {
      version: 1,
      maintenanceStart: jstAhead(1, '10:00'),
      maintenanceEnd: jstAhead(1, '12:00'),
    });
    expect(m.body.warnings.map((w: { code: string }) => w.code)).toEqual([
      'MAINTENANCE_SHORT_NOTICE',
      'MAINTENANCE_OUTSIDE_WINDOW',
    ]);
    const onlyPeriod = await api(t, 'PATCH', `/notices/${notice.id}`, admin.l, {
      version: 2,
      displayUntil: at(3 * DAY),
    });
    expect(onlyPeriod.body.warnings).toEqual([]);
  });

  it('変更なしは版を進めない。版の違いは 409 VERSION_CONFLICT（最終更新者・現在の内容つき）。同時の更新は片方だけ成功する', async () => {
    const { notice } = await createNotice({ body: '同じ' });
    const same = await api(t, 'PATCH', `/notices/${notice.id}`, admin.l, {
      version: 1,
      body: '同じ',
    });
    expect(same.status).toBe(200);
    expect(same.body.notice.version).toBe(1);

    await api(t, 'PATCH', `/notices/${notice.id}`, admin.l, { version: 1, body: '先に更新' });
    const r = await api(t, 'PATCH', `/notices/${notice.id}`, admin.l, {
      version: 1,
      body: '遅れて更新',
    });
    expectProblem(r, 409, 'VERSION_CONFLICT');
    expect(r.body.conflict).toMatchObject({
      resource: 'notice',
      id: notice.id,
      deleted: false,
      currentVersion: 2,
      lastUpdatedBy: { id: admin.user.id },
    });
    expect(r.body.conflict.current.body).toBe('先に更新');

    const rs = await Promise.all(
      ['X', 'Y', 'Z'].map((body) =>
        api(t, 'PATCH', `/notices/${notice.id}`, admin.l, { version: 2, body }),
      ),
    );
    expect(rs.filter((x) => x.status === 200)).toHaveLength(1);
    expect(rs.filter((x) => x.status === 409)).toHaveLength(2);
  });

  it('存在しない・不正な ID は 404。版の欠落・本文の空・未知の項目は 400', async () => {
    const { notice } = await createNotice();
    expectProblem(
      await api(t, 'PATCH', '/notices/00000000-0000-4000-8000-000000000000', admin.l, {
        version: 1,
      }),
      404,
      'NOT_FOUND',
    );
    expectProblem(await api(t, 'PATCH', '/notices/xyz', admin.l, { version: 1 }), 404, 'NOT_FOUND');
    expectProblem(
      await api(t, 'PATCH', `/notices/${notice.id}`, admin.l, { body: 'x' }),
      400,
      'VALIDATION_FAILED',
    );
    expect(
      (await api(t, 'PATCH', `/notices/${notice.id}`, admin.l, { version: 1, body: '' })).body
        .errors[0].code,
    ).toBe('REQUIRED');
    expect(
      (await api(t, 'PATCH', `/notices/${notice.id}`, admin.l, { version: 1, createdBy: 'x' })).body
        .errors[0].code,
    ).toBe('UNKNOWN_FIELD');
    // 日時の形式は入力の時点で検査される
    expect(toJstIso(new Date('2026-11-20T01:00:00Z'))).toBe('2026-11-20T10:00:00+09:00');
  });
});

describe('SEC-071：今すぐ終了（endNow）と、監査に残す本文', () => {
  const patch = (id: string, body: Record<string, unknown>) =>
    api(t, 'PATCH', `/notices/${id}`, admin.l, body);

  it('表示中のお知らせ：サーバーの現在時刻で終了し、帯に出なくなる。監査に本文と endNow が残る', async () => {
    const { notice } = await createNotice({ body: '終了する案内' });
    const r = await patch(notice.id, { version: 1, endNow: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const n = noticeWithWarningsSchema.parse(r.body).notice;
    expect(n.version).toBe(2);
    expect(Math.abs(new Date(n.displayUntil).getTime() - Date.now())).toBeLessThan(10_000);
    expect(n.displayFrom).toBe(notice.displayFrom); // 表示中なら開始は動かさない
    expect((await publicActive()).body.items).toHaveLength(0);
    const a = await t.owner.auditLog.findMany({
      where: { action: 'notice.update', targetId: notice.id },
    });
    expect(a[0]?.detail).toEqual({ fields: ['displayUntil'], body: '終了する案内', endNow: true });
  });

  it('予約中（開始が未来）のお知らせ：開始を現在の1秒前に寄せて、予約を取り消せる', async () => {
    const { notice } = await createNotice({ displayFrom: at(DAY), displayUntil: at(2 * DAY) });
    const r = await patch(notice.id, { version: 1, endNow: true });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const n = noticeWithWarningsSchema.parse(r.body).notice;
    const from = new Date(n.displayFrom).getTime();
    const until = new Date(n.displayUntil).getTime();
    expect(until - from).toBe(1000);
    expect(Math.abs(until - Date.now())).toBeLessThan(10_000);
    expect((await publicActive()).body.items).toHaveLength(0);
  });

  it('すでに終了している：200 で何も変えない（版も進めない）', async () => {
    const { notice } = await createNotice({ displayFrom: at(-2 * HOUR), displayUntil: at(-HOUR) });
    const r = await patch(notice.id, { version: 1, endNow: true });
    expect(r.status).toBe(200);
    const n = noticeWithWarningsSchema.parse(r.body).notice;
    expect(n).toMatchObject({
      version: 1,
      displayFrom: notice.displayFrom,
      displayUntil: notice.displayUntil,
    });
  });

  it('日時の項目と併用すると 400（endNow・INVALID_FORMAT）。false は 400。版の違いは 409', async () => {
    const { notice } = await createNotice();
    const both = await patch(notice.id, { version: 1, endNow: true, displayUntil: at(DAY) });
    expectProblem(both, 400, 'VALIDATION_FAILED');
    expect(both.body.errors[0]).toMatchObject({ field: 'endNow', code: 'INVALID_FORMAT' });
    expect((await patch(notice.id, { version: 1, endNow: false })).status).toBe(400);
    expectProblem(await patch(notice.id, { version: 9, endNow: true }), 409, 'VERSION_CONFLICT');
  });

  it('作成の監査にも本文が残る（公開した文。1,000文字まで）', async () => {
    const body = 'あ'.repeat(1000);
    const { notice } = await createNotice({ body });
    const a = await t.owner.auditLog.findMany({
      where: { action: 'notice.create', targetId: notice.id },
    });
    expect(a[0]?.detail).toEqual({ body, hasMaintenance: false });
  });

  it('本文の不可視・双方向の制御文字は 400 INVALID_FORMAT（SEC-069）', async () => {
    const r = await api(
      t,
      'POST',
      '/notices',
      admin.l,
      valid({ body: 'お問い合わせ ' + String.fromCharCode(0x202e) + 'moc.elpmaxe' }),
    );
    expectProblem(r, 400, 'VALIDATION_FAILED');
    expect(r.body.errors[0]).toMatchObject({ field: 'body', code: 'INVALID_FORMAT' });
  });
});

describe('SEC-070：#8 の短いメモリ保持と件数の上限', () => {
  it('保持の間は DB の直接の書き込みが見えず、時間が過ぎると見える。書き込んだタスクでは即座に捨てる', async () => {
    const c = await createTestApp({ activeNoticeCacheMs: 10_000 });
    try {
      const adm = await newAdmin(c);
      const get = async () =>
        ((await call(c, { method: 'GET', url: '/api/v1/notices/active', origin: false })).body
          .items as { id: string }[]) ?? [];
      const row = (body: string) => ({
        body,
        displayFrom: new Date(Date.now() - HOUR),
        displayUntil: new Date(Date.now() + DAY),
        createdById: adm.user.id,
        updatedById: adm.user.id,
      });
      const base = (await get()).length;
      c.clock.advance(11_000); // 最初の取得の保持を過ぎさせる
      const first = await c.owner.notice.create({ data: row('保持1') });
      try {
        expect(await get()).toHaveLength(base + 1);
        await c.owner.notice.create({ data: row('保持2') });
        expect(await get()).toHaveLength(base + 1); // 保持中は古いまま
        c.clock.advance(11_000);
        expect(await get()).toHaveLength(base + 2); // 期限切れで追いつく

        await c.owner.notice.create({ data: row('保持3') });
        expect(await get()).toHaveLength(base + 2); // また保持中
        const patched = await api(c, 'PATCH', `/notices/${first.id}`, adm.l, {
          version: 1,
          body: '保持1を更新',
        });
        expect(patched.status, JSON.stringify(patched.body)).toBe(200);
        expect(await get()).toHaveLength(base + 3); // 書き込みで即座に捨てられた
      } finally {
        await c.owner.notice.deleteMany({ where: { createdById: adm.user.id } });
      }
    } finally {
      await c.close();
    }
  });

  it('#8 が返すのは新しい順に最大 20 件', async () => {
    const row = (i: number) => ({
      body: 'N' + String(i),
      displayFrom: new Date(Date.now() - HOUR - i * 1000),
      displayUntil: new Date(Date.now() + DAY),
      createdById: admin.user.id,
      updatedById: admin.user.id,
    });
    await t.owner.notice.createMany({ data: Array.from({ length: 22 }, (_, i) => row(i)) });
    const items = (await publicActive()).body.items as { body: string }[];
    expect(items).toHaveLength(20);
    expect(items[0]?.body).toBe('N0');
  });
});
