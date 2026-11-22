import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import {
  buildEnvConfig,
  buildOrgConfig,
  type Ctx,
  type EnvConfig,
  type EnvName,
} from '../lib/config.js';
import {
  createEnvironment,
  createOrganization,
  type EnvironmentStacks,
} from '../lib/environment.js';

/** synth・試験専用の仮の値（実在しない。AWS には接続しない）。 */
export const TEST_CTX: Ctx = { allowPlaceholders: 'true', buildId: 'test-build-1-abcdef01234' };

export interface Built {
  cfg: EnvConfig;
  app: cdk.App;
  stacks: EnvironmentStacks;
  t: Record<keyof EnvironmentStacks, Template>;
}

export function buildEnv(envName: EnvName, extra: Ctx = {}): Built {
  const app = new cdk.App({ context: { ...TEST_CTX, ...extra } });
  const cfg = buildEnvConfig(envName, { ...TEST_CTX, ...extra });
  const stacks = createEnvironment(app, cfg);
  const t = Object.fromEntries(
    Object.entries(stacks).map(([k, v]) => [k, Template.fromStack(v as cdk.Stack)]),
  ) as Built['t'];
  return { cfg, app, stacks, t };
}

export function buildOrg() {
  const app = new cdk.App({ context: { ...TEST_CTX } });
  const prod = buildEnvConfig('prod', TEST_CTX);
  const stg = buildEnvConfig('stg', TEST_CTX);
  const org = buildOrgConfig(TEST_CTX);
  const stacks = createOrganization(app, org, prod, stg);
  return {
    org,
    stacks,
    management: Template.fromStack(stacks.organization),
    logArchive: Template.fromStack(stacks.logArchive),
  };
}

type Json = Record<string, unknown>;

export interface FlatStatement {
  Effect: string;
  Action: string[];
  Resource: unknown;
  Condition?: Json;
  Principal?: unknown;
  roles: string[];
  sid?: string;
}

const arr = (v: unknown): string[] =>
  v === undefined ? [] : Array.isArray(v) ? (v as string[]) : [v as string];

/** テンプレート中のすべての IAM ポリシー（AWS::IAM::Policy）の文を、付いているロールの論理 ID と共に平らにする。 */
export function iamPolicyStatements(t: Template): FlatStatement[] {
  const out: FlatStatement[] = [];
  const policies = t.findResources('AWS::IAM::Policy');
  for (const p of Object.values(policies)) {
    const props = p['Properties'] as Json;
    const roles = (props['Roles'] as Array<{ Ref: string }> | undefined)?.map((r) => r.Ref) ?? [];
    const doc = props['PolicyDocument'] as { Statement: Json[] };
    for (const s of doc.Statement) {
      out.push({
        Effect: s['Effect'] as string,
        Action: arr(s['Action']),
        Resource: s['Resource'],
        Condition: s['Condition'] as Json | undefined,
        roles,
        sid: s['Sid'] as string | undefined,
      });
    }
  }
  return out;
}

/** ロールの論理 ID の接頭辞（例：opsTaskRole）で、そのロールに付いた文を取り出す。 */
export function statementsOfRole(t: Template, logicalIdPrefix: string): FlatStatement[] {
  return iamPolicyStatements(t).filter((s) => s.roles.some((r) => r.startsWith(logicalIdPrefix)));
}

export const lower = (v: unknown): string => JSON.stringify(v).toLowerCase();
