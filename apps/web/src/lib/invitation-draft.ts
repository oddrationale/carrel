import type { InvitationDetails } from '@carrel/shared';

/** What someone accepting an invitation has filled in, but for the password. */
export interface InvitationDraft {
  code: string;
  details: InvitationDetails;
  name: string;
  email: string;
  /** The email that was sent to that address, if one was */
  request?: string;
}
const KEY = 'carrel.invitation';

type SavedInvitation = InvitationDraft | { code: string; details?: undefined };

/** (For this tab only, and gone when it's closed.) */
export function loadDraft(): SavedInvitation | null {
  try {
    const d = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as SavedInvitation | null;
    if (typeof d?.code !== 'string') return null;
    if (!d.details) return { code: d.code };
    return typeof d.name === 'string' ? d : null;
  } catch {
    return null;
  }
}

export function saveDraft(d: SavedInvitation | null) {
  try {
    if (d) sessionStorage.setItem(KEY, JSON.stringify(d));
    else sessionStorage.removeItem(KEY);
  } catch {
    // Storage may be off. Then it lasts as long as the page.
  }
}
