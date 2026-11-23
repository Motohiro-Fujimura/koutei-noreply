import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// 基底イメージの古さの確認（RV7-026・SEC-149・SEC-150）と、ci.yml の形の検査の要点を、文面で確かめる。
const root = resolve(import.meta.dirname, '..', '..', '..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');
const strip = (s: string) =>
  s
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n');

const SHA_PIN = /^\s*-?\s*uses:\s*\S+@[0-9a-f]{40}(\s|$)/;
const DIGEST_RE = '^node:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$';

describe('base-image-check.yml（毎週の基底イメージのダイジェストの確認）', () => {
  const wf = strip(read('.github/workflows/base-image-check.yml'));

  it('週1回の schedule と workflow_dispatch で動く', () => {
    expect(wf).toMatch(/^on:\s*$/m);
    expect(wf).toMatch(/schedule:\s*\n\s*- cron: '[^']+'/);
    expect(wf).toMatch(/cron: '\S+ \S+ \S+ \* \d'/); // 曜日を指定した週1回
    expect(wf).toMatch(/^\s*workflow_dispatch:/m);
  });
  it('権限は contents: read だけ（書き込みの権限を持たない）', () => {
    const perms = wf.match(/^permissions:\s*\n((?:[ ]+\S.*\n)+)/m);
    expect(perms?.[1]?.trim()).toBe('contents: read');
    expect(wf).not.toMatch(/:\s*write\b/);
    expect(wf).not.toMatch(/secrets\./);
  });
  it('外部の action はコミットの SHA（40桁）で固定している', () => {
    const uses = wf.split('\n').filter((l) => /\buses:/.test(l));
    expect(uses.length).toBeGreaterThan(0);
    for (const l of uses) expect(l).toMatch(SHA_PIN);
  });
  it('docker/check-base-digest.sh を流す', () => {
    expect(wf).toContain('sh docker/check-base-digest.sh');
  });
});

describe('docker/check-base-digest.sh', () => {
  const sh = read('docker/check-base-digest.sh');
  it('Dockerfile の ARG NODE_IMAGE を読み、16進64文字の形を検査し、imagetools inspect で比べる', () => {
    expect(sh).toContain("sed -n 's/^ARG NODE_IMAGE=//p'");
    expect(sh).toContain(DIGEST_RE);
    expect(sh).toContain('docker buildx imagetools inspect');
    expect(sh).toMatch(/oci.{1,2}image.{1,2}index/);
  });
});

describe('ci.yml のリリースのビルドの形の検査（SEC-150）', () => {
  const ci = read('.github/workflows/ci.yml');
  it('ダイジェストの形を 16進64文字に限り（? の並びで済ませない）、新しいワークフローと同じ式を使う', () => {
    expect(ci).toContain(DIGEST_RE);
    expect(ci).not.toMatch(/sha256:\?{8,}/);
    expect(ci).not.toContain('NODE_IMAGE_PINNED:'); // 値を env に重ねて持たない（SEC-143）
  });
  it('Dependabot に docker（/）がある', () => {
    const d = read('.github/dependabot.yml');
    expect(d).toMatch(/package-ecosystem: docker\s*\n\s*directory: \//);
  });
});

describe('check-base-digest.sh の版の確認・再試行・結果の記録（SEC-151〜154）', () => {
  const sh = read('docker/check-base-digest.sh');
  const ci = read('.github/workflows/ci.yml');
  it('変種を固定しないタグの Node の版（linux/amd64 の NODE_VERSION）と比べ、違えば古い（1）、読めなければ確認できない（2）', () => {
    expect(sh).toContain("--format '{{json .Image}}'");
    expect(sh).toContain('NODE_VERSION=');
    expect(sh).toContain('linux/amd64');
    expect(sh).toMatch(/pinned_ver.*!= .*float_ver|"\$pinned_ver" != "\$float_ver"/);
    expect(sh).toMatch(/return 2/);
  });
  it('確認できない（2）のときだけ再試行し、既定は3回', () => {
    expect(sh).toContain('CHECK_ATTEMPTS:-3');
    expect(sh).toMatch(/\[ "\$rc" -ne 2 \] \|\| \[ "\$n" -ge "\$attempts" \]/);
  });
  it('結果（一致・古い・確認できない）を区別して GITHUB_STEP_SUMMARY に書き、未設定でも動く', () => {
    for (const w of ['一致', '古い', '確認できない']) expect(sh).toContain(`summary "${w}"`);
    expect(sh).toMatch(/if \[ -n "\$\{GITHUB_STEP_SUMMARY:-\}" \]/);
  });
  it('ARG NODE_IMAGE= の行がちょうど1つであることを、スクリプトと ci.yml の両方で確かめる', () => {
    for (const t of [sh, ci]) {
      expect(t).toContain("grep -c '^ARG NODE_IMAGE='");
      expect(t).toContain(DIGEST_RE);
    }
  });
  it('linux/amd64 と linux/arm64 の両方を確かめ、Docker の manifest list も index として受け付ける', () => {
    expect(sh).toContain('linux/amd64 linux/arm64');
    expect(sh).toMatch(/docker.{1,2}distribution.{1,2}manifest.{1,2}list/); // Docker の manifest list
    expect(sh).toMatch(/oci.{1,2}image.{1,2}index/);
  });
  it('再試行の回数・間隔は正の整数に限り上限を置く。版は数字3つの形だけ。要約の :: を無害にする（SEC-156・157）', () => {
    expect(sh).toContain('"$attempts" -gt 10');
    expect(sh).toContain('"$retry_sleep" -gt 300');
    expect(sh).toContain('^[0-9]+');
    expect(sh).toContain("sed 's/::/: :/g'");
  });
  it('スクリプトは読むだけ（pull・push・login・run をしない）', () => {
    expect(sh).not.toMatch(/docker (pull|push|login|run|build)\b/);
  });
});
