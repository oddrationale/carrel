# carrel-downloads

Downloads that go on when Carrel is in the background, the phone is locked, or the app was swiped away. Android 14
and later: a [user-initiated data transfer job](https://developer.android.com/develop/background-work/background-tasks/uidt).
On older phones, and in an app without this module, `src/offline/downloads.ts` fetches the files itself, as before.

- `Fetcher.kt` gets one file. It goes on from the `.part` file, only with the same version (`If-Range`), and gives
  the file its name once its size and checksum are right.
- `Queue.kt` is what is to be fetched, for one person and one server, kept across restarts. **Whoever writes to a
  file asks it first** (`ifMine`): after `remove` or `clear` has returned, nothing of that is written any more.
- `Vault.kt` keeps the sign-in while there is something to fetch, sealed with a key that stays in the phone's keystore.
- `DownloadJob.kt` is the job with its notification, `Carrier.kt` schedules it, `DownloadsModule.kt` is for JavaScript.

`network()` isn't used yet. It says on every Android whether the app is on Wi-Fi only and whether that is metered.

`stay` and `leave` (`StayJob.kt`) keep the app going in the background, with a notification, while it sends a file. Only
`leave` is used now: `src/lib/uploads.ts` calls it once when the app starts, so that nothing from before is left. For
uploads in the background, it would also call `stay` with the first file and with each per cent, `leave` when nothing is
left to send, and listen to `stopped`. React Native's timers stand still in the background, so what waits has to use
`later` and `runDue` (`src/lib/later.ts`). Android 13 and older can't do it.

`Fetcher` and `Queue` need no Android. Their tests run on the computer, after `expo prebuild`:

    cd apps/mobile/android && ../scripts/gradle.sh :carrel-downloads:testDebugUnitTest
