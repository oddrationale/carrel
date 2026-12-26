import { File, Paths } from 'expo-file-system';
import { openDatabaseSync } from 'expo-sqlite';

import type { Disk } from './disk';

export const openDb: Disk['openDb'] = (path) => {
  // Beside the other files of this app (phone-disk.ts). SQLite wants a path, not an address.
  const root = decodeURI(new File(Paths.document, 'carrel').uri.replace(/^file:\/\//, ''));
  // (A connection of its own: one that was closed isn't given out again.)
  const db = openDatabaseSync(path, { useNewConnection: true }, root);
  return {
    run: (sql, ...values) => void db.runSync(sql, values),
    all: (sql, ...values) => db.getAllSync(sql, values),
    close: () => db.closeSync(),
  };
};
