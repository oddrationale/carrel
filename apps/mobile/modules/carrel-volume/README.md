# carrel-volume

The phone's volume buttons turn pages in the reader (#496). Android's WebView doesn't give these keys to the page, so
they are taken where they reach the app's screen. `src/lib/volume-buttons.ts` uses it.

- **The buttons are taken only while something listens for `press`.** Without a listener they change the volume, so
  there is nothing to switch off: not after leaving the reader, and not after a reload of the JavaScript.
- `press`: `{ dir }`, 1 for volume down, -1 for volume up. Once for each press; holding a button does no more.
- A dialog or a sheet has a window of its own, which gets the keys itself.
