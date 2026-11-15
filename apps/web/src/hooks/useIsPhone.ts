import { useMediaQuery } from '@mantine/hooks';
import { PHONE_MEDIA_QUERY } from '../config';

/** スマートフォンの区分（767px 以下）かどうか。CSS のメディアクエリと同じ値（設計 10.1）。 */
export function useIsPhone(): boolean {
  return useMediaQuery(PHONE_MEDIA_QUERY, false, { getInitialValueInEffect: false }) ?? false;
}
