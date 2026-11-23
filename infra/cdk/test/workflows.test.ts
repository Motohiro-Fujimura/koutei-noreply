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
const DIGEST_RE = '^node:[^@]+@sha256:[0-9a-f]{64}$';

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
    expect(sh).toContain('application/vnd.oci.image.index');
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
