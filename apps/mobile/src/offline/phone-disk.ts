import { Directory, File, FileMode, Paths, type FileDigestAlgorithm } from 'expo-file-system';

import { withSureLists } from './disk';
import { openDb } from './phone-db';

/** (Not the cache folder: Android empties that when room gets short.) */
const root = new Directory(Paths.document, 'carrel');
const file = (path: string) => new File(root, ...path.split('/'));
const folder = (path: string) => (path ? new Directory(root, ...path.split('/')) : root);

export const phoneDisk = withSureLists({
  read(path) {
    const f = file(path);
    return f.exists ? f.textSync() : null;
  },
  write(path, content) {
    const f = file(path);
    f.parentDirectory.create({ intermediates: true, idempotent: true });
    f.writeSync(content);
  },
  move: (from, to) => file(from).moveSync(file(to), { overwrite: true }),
  remove(path) {
    const f = file(path);
    if (f.exists) return f.delete();
    const d = folder(path);
    if (d.exists) d.delete();
  },
  isThere: (path) => folder(path).exists,
  list(path) {
    const d = folder(path);
    return d.exists ? d.list().map((e) => e.name) : [];
  },
  size(path) {
    const f = file(path);
    return f.exists ? f.size : null;
  },
  start(path, length) {
    const handle = file(path).open(FileMode.ReadOnly);
    try {
      return String.fromCharCode(...handle.readBytesSync(length));
    } finally {
      handle.close();
    }
  },
  sha256: (path) => file(path).digest('SHA-256' as FileDigestAlgorithm),
  free: () => Paths.availableDiskSpace,
  uri: (path) => file(path).uri,
  openDb,
});
