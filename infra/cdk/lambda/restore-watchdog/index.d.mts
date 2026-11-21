export interface WatchdogTask {
  taskArn: string;
  startedAtMs: number;
}
export interface WatchdogOptions {
  warnMinutes: number;
  maxMinutes: number;
  warnWindowMinutes: number;
}
export function evaluate(
  tasks: WatchdogTask[],
  nowMs: number,
  opts: WatchdogOptions,
): { warn: string[]; stop: string[] };
export function message(kind: 'warn' | 'stop', taskArn: string): string;
export function handler(): Promise<{ warn: string[]; stop: string[] }>;
