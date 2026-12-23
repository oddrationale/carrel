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

/** (For this tab only, and gone when it's closed.) */
export function loadDraft(): InvitationDraft | null {
  try {
    const d = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as InvitationDraft | null;
    return typeof d?.code === 'string' && d.details && typeof d.name === 'string' ? d : null;
  } catch {
    return null;
  }
}

export function saveDraft(d: InvitationDraft | null) {
  try {
    if (d) sessionStorage.setItem(KEY, JSON.stringify(d));
    else sessionStorage.removeItem(KEY);
  } catch {
    // Storage may be off. Then it lasts as long as the page.
  }
}
