import { skipSeconds } from '@carrel/client';
import { usePref } from '../lib/prefs';

/** How far a skip button jumps, in seconds (chosen in Settings). */
export const useSkip = (which: 'skipBack' | 'skipForward') => skipSeconds(usePref(which, 30)[0]);
