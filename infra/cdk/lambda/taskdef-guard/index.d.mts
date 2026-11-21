export interface GuardContext {
  guardedFamilies: string[];
  cfnExecRoleName: string;
  allowedTaskDefinitionArns: Set<string>;
  /** RunTask を呼んでよい主体（migrate・smoke のステートマシンのロールの名前） */
  stateMachineRoleNames: string[];
  /** restore のファミリー名と、その RunTask を呼んでよいロール（復元用ロール）の名前（SEC-126） */
  restoreFamily: string;
  restoreRoleName: string;
  /** restore のタスクのセキュリティグループ（これ以外・公開 IP ありの起動は停止。SEC-135）。空なら検査しない */
  restoreSecurityGroupId?: string;
}
export interface GuardResult {
  action: 'ignore' | 'deregister' | 'stop';
  reason: string;
  targets: string[];
}
export function evaluate(event: unknown, ctx: GuardContext): GuardResult;
export function message(result: GuardResult, event: unknown): string;
export function handler(event: unknown): Promise<GuardResult>;
