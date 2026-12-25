# carrel-sharing

Receives files that another app shares with Carrel, or opens with it (#116). **Nothing uses it yet, and it is switched
off:** Android only offers Carrel once the app has called `offer`. So the app can bring the rest over the air.

- `offer(books, anyFile)`: whether Carrel is offered for ebooks, PDFs and audio, and for files of an unknown kind
  (many file managers call an EPUB that; it also shows Carrel for files it can't read). Android remembers it, also
  after an update of the app.
- `take()`: the files that have come since the last time: `{ uri, name, size, type }`. The event `shared` says that there are some.
  They are only readable until the app is closed, so copy them first.
- `copy(uri, to)`: writes one to a file of the app, piece by piece. Returns its size.

`ReceiveFiles` is what Android starts. It has no screen: it keeps the addresses, hands the permission to read them on
to the app, and is gone. It doesn't take the app's own files, which another app could name to get at them.
