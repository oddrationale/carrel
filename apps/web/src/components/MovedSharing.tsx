import { movedSharing, type BookSummary } from '@carrel/shared';

/**
 * That moving books into another changes who sees them, when it does; and into a shared book, the choice to share
 * what comes along. (Phrasing content only: it stands inside a paragraph.)
 */
export function MovedSharing({
  from,
  into,
  share,
  onShare,
}: {
  from: BookSummary[];
  into: BookSummary;
  share: boolean;
  onShare: (share: boolean) => void;
}) {
  const words = movedSharing(from, into, share);
  if (!words) return null;
  return (
    <>
      <span className="mt-2 block text-text" role="status" data-testid="moved-sharing">
        {words}
      </span>
      {into.shared && (
        <label className="mt-2 flex min-h-10 cursor-pointer items-center gap-3 text-body text-text">
          <input type="checkbox" checked={share} onChange={(e) => onShare(e.target.checked)} />
          Share {from.length > 1 ? 'them' : 'it'} with everyone here
        </label>
      )}
    </>
  );
}
