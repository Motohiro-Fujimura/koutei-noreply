export interface MirrorEvent {
  timestamp: number;
  message: string;
}
export function transform(payload: {
  logEvents?: Array<{ id?: string; timestamp: number; message: string }>;
}): MirrorEvent[];
export function streamNameFor(timestampMs: number): string;
export function handler(event: { awslogs: { data: string } }): Promise<{ copied: number }>;
