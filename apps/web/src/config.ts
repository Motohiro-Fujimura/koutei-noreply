import { PHONE_MAX_WIDTH } from './shared';

export const API_BASE = '/api/v1';
export const PHONE_MEDIA_QUERY = `(max-width: ${PHONE_MAX_WIDTH}px)`;
/** 保守中の再接続間隔（詳細設計 画面 SCR-E：60秒ごと） */
export const MAINTENANCE_RECONNECT_MS = 60_000;
