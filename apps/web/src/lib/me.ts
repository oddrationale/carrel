import { useQuery } from '@tanstack/react-query';
import { meQuery } from './places';

/**
 * Whether you run this server, so have its source folders, backups and people too. (Servers from before there could
 * be others don't say; then you do.) Undefined until it's known.
 */
export function useRunsServer(): boolean | undefined {
  const { data } = useQuery(meQuery);
  return data?.user && (data.user.role ?? 'owner') === 'owner';
}
