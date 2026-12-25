import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, TriangleAlert } from 'lucide-react';
import { api, qk } from '../lib/api';

/** Opens Needs attention, and says how many there are. Not there when there are none. */
export function AttentionRow() {
  const count = useQuery({ queryKey: qk.needs, queryFn: api.needsALook }).data?.items.length;
  if (!count) return null;
  return (
    <Link
      to="/settings/attention"
      className="flex min-h-[72px] items-center gap-4 px-4 py-3 hover:bg-surface-2"
      data-testid="attention-row"
    >
      <span className="flex w-6 flex-none justify-center text-warning">
        <TriangleAlert size={22} strokeWidth={1.75} />
      </span>
      <span className="min-w-0 flex-1 text-body">Needs attention</span>
      <span className="tag tag-warn">{count}</span>
      <ChevronRight size={20} className="text-text-muted" />
    </Link>
  );
}
