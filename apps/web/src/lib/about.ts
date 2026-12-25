import { aboutLine } from '@carrel/shared';
// Read when the app is built. release-please raises it with every release.
import { version } from '../../package.json';

export const ABOUT = aboutLine(version);
export const APP_VERSION = version;
