# carrel-sharing

Receives files that another app shares with Carrel, or opens with it (#116). It is switched off until the app has
called `offer`. `src/lib/uploads.ts` uses it.

- **Nothing is uploaded before the person has seen the files in Carrel and pressed Upload.**
- **The name another app gives is only to show and to send. Never use it as a path**, also not for `copy`.
- Files shared while nobody is signed in stay here (in memory) until someone is, and `take` gets them.

- `offer(books, anyFile)`: whether Carrel is offered for ebooks, PDFs and audio, and for files of an unknown kind
  (many file managers call an EPUB that; it also shows Carrel for files it can't read). Android remembers it, also
  after an update of the app.
- `take()`: the files that have come since the last time: `{ uri, name, size, type }`. The event `shared` says that there are some.
  They are only readable until the app is closed.
- `copy(uri, to)`: writes one to a file of the app, piece by piece. Returns its size.

`ReceiveFiles` is what Android starts. It has no screen: it keeps the addresses, hands the permission to read them on
to the app, and is gone. It doesn't take the app's own files, which another app could name to get at them.
