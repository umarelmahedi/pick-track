# Pick Track

**Developer:** Umar Elmahedi

An offline-first Progressive Web App for tracking picking orders, shift time, breaks, and downtime.

Built with vanilla HTML, CSS, and JavaScript. No build step, server code, or runtime dependencies; records are stored in IndexedDB on the device.

## Project structure

- `index.html` — app markup and PWA metadata
- `styles.css` — responsive light/dark interface
- `app.js` — app logic, IndexedDB persistence, reports, and full-data backup/restore
- `sw.js` — offline cache and update version
- `manifest.webmanifest` — installable app metadata
- `test/` — Node.js unit tests for calculation and reporting logic
- `logo.png` — PickTrack Green Navigation Logo used in the app
- `icon-192.png`, `icon-512.png`, `apple-touch-icon.png` — matching install icons
- `pick-track-green-navigation-logo-source.png` — full-resolution source artwork

## Run and test

Serve the folder locally:

```sh
python3 -m http.server 8080
```

Then open `http://localhost:8080`. Install and offline features require HTTPS (or localhost).

Run unit tests with Node.js 18 or newer:

```sh
npm test
```

## Install on Android
1. Open the app's HTTPS address in **Chrome**.
2. Tap the menu (⋮), then **Install app**. If that option is not shown, choose **Add to Home screen** and follow the prompts.
3. Open Pick Track from your Home screen or app launcher. Visit it once while online so its files are cached; after that it works offline.

## Install on iPhone
1. Open the HTTPS address in **Safari**.
2. Tap Share, then **Add to Home Screen**, then Add.
3. Open it once while online so everything is cached. After that it works offline.

## Using it
- Type Requested and tap Start order. The order stays OPEN. Whenever you find something missing, enter the quantity and tap Add; each entry is added to Total missing. Remaining expected = Requested - Total missing. Entries can be edited in place (change the number) or deleted. Order start and finish timestamps are recorded automatically. The app shows clock times only; full timestamps are preserved in the full-data backup. The live order shows its start time and elapsed duration; completed orders show start time, finish time, and total duration. Older orders without timestamps remain supported. An open order survives closing the app. Totals count completed orders only.
- Status: COMPLETE (nothing missing), SHORT (some missing), NO STOCK (everything missing).
- Picked pieces = Requested - Total missing. Shortage = Total missing. Orders saved by earlier versions are converted automatically on read; nothing is rewritten or lost.
- Change the date to work on another day; each day is stored separately and never overwritten. History lists every day, marks the most productive one, and shows weekly totals (weeks start Monday). Tap a day to review or edit its orders.
- Target and working time: tap Start shift and Finish shift to record the current time (the time boxes stay editable if you forget). Start break / End break records breaks. Start downtime / End downtime records battery changes or any other non-working time; an optional reason is saved for each downtime. Both are separately listed and editable. Net working time = shift duration - breaks - downtime; pieces per hour uses net working time and updates while the shift is running. The target you set becomes the default for new days; past days keep their own.
- Pick rate = picked / requested. Target done = picked / daily target.
- **Profile & Settings:** save a display name and optional role locally on the device. Choose scheduled shift days (Monday-Friday by default; Saturday and Sunday are off), and configure an in-app break suggestion when completed picked pieces reach a percentage of the daily target (50% by default). It appears once per active workday; choose Start break or dismiss it for that day. Shift days, profile, and reminder preferences are included in full-data backups.
- Text-entry fields disable browser autofill, autocorrect, and spellcheck to help prevent store codes, reasons, and order values from being changed unexpectedly.
- Reports tab: daily summary text with Copy, plus a full-data CSV backup and restore.

## Backups and data safety
The app only deletes a single order after confirmation, except when you explicitly restore a full backup. Restore replaces all local orders, workdays, shift/break/downtime records, settings, and any open order; the app asks for confirmation before doing so. The restore is applied as one IndexedDB transaction. Safari can clear site data for sites not used for several weeks if the app is not installed to the Home Screen, so install it and export a full backup regularly.

## Updating
Keep the app version in `package.json` and `APP_VERSION` in `app.js` aligned. Increment both and the cache name `V` in `sw.js` for each release so devices refresh cached files. The app data remains in IndexedDB when the service-worker cache is refreshed.

## Logo and colours
The PickTrack Green Navigation Logo is used in the header and Reports section. Its navigation mark is used for the Home Screen icons (`icon-192.png`, `icon-512.png`, `apple-touch-icon.png`). The app colours follow the logo: lime green `#a6c141` with a deep green header and summary card.

## WMS performance
While an order is open you can type the performance percentage the WMS shows for it (optional). It is stored with the order, shown on the order card and in the full-data backup and daily report, and can be edited later. Completed order cards mark the best duration and highest WMS separately, and compare both measures with the previous completed order when values are available. WMS performance is kept separate: the app's own pick rate, target and pieces-per-hour figures never use it.

## Order sections
Only one of the two order cards is active at a time. With no open order, Start order is active and the ORDER OPEN card is greyed out. While an order is open, the ORDER OPEN card is active and Start order is greyed out until you complete or cancel it.

## Daily report
The report includes shift start and end times, working time, every break and downtime interval with its start, finish, and duration, and their totals. The full-data backup retains each workday's underlying shift, break, and downtime records.

## Shift rules
- Each day has one shift. Start shift can be pressed once per day (for today only). Finish shift records the end and can only be pressed while the shift is running and no order is open.
- A new shift can only be started on a scheduled workday. Change the weekly schedule in Profile & Settings; this does not stop an existing shift or prevent adding missed orders.
- Orders can only be started during a running shift, outside a break or downtime. When no shift is running for today, a banner above the order card has a Start shift now button. Before the shift starts, or after it is finished, the Start order card is greyed out and a message explains why.
- Breaks and downtime can only be started during a running shift and cannot overlap each other. A break still requires no open order. Downtime may be started during an open order; the order timer pauses until downtime ends, and the pause is excluded from that order's duration.
- The Start and Finish time boxes are locked until the shift has been started. They stay editable afterwards for corrections. Clearing the Finish box re-opens a finished shift if it was finished by mistake.
- A shift that runs past midnight stays attached to the day it started on, and the app opens on that day while the shift is running. A shift left unfinished for more than 14 hours no longer blocks the next day's shift; open that day and enter its finish time.
- All counters (summary card, order list, reports, History, weekly totals) follow the selected date. Orders, breaks, downtime, and times are always saved against the shift date.

## Folding sections
Every section can be folded and unfolded by tapping its title. The section in use opens by itself: Start new order is open while you can start an order, Open order opens when you start one, and Target and working time opens when the shift has not been started. After that your own folding is respected until the situation changes (for example an order is opened or completed).

## Finishing a shift, mistakes and missed orders
- **Early finish:** Finish shift can be recorded whenever the shift is running, provided there is no open order, break, or downtime. Finishing asks for confirmation. The editable Finish time accepts shorter shifts.
- **No accidental finish:** Finish shift is locked while a break or downtime is running, and asks for confirmation before finishing.
- **Reopen shift:** if a shift was finished by mistake, press Reopen shift (in the message above the order card, or in Target and working time) to continue adding orders. It is available while the shift is still within its normal running window (14 hours from the start).
- **Add missed orders:** under Orders, enter requested, total missing, optional store, WMS %, and optional start/finish times in the form. Store numbers keep leading zeros. Works for any day up to today, even without a shift. These orders count in every total and report, are tagged "Added manually", and are included in the full-data backup. They are left out of average time per order.

## Store numbers and four-sided cages (all optional)
- **Store number:** enter it when you start an order (and edit it later while the order is open). It shows on the order card and is included in the full-data backup.
- **Stores that cannot take four-sided cages:** in Target and working time, type the store numbers separated by commas (you can do this when you start the shift, or any time). The list is remembered for the next day.
- **Warning:** if the store of an order is on that list, a red warning appears when you type it and again inside the open order, with a tick box "I have chosen the right cage". If you complete the order without the tick, the app asks "Did you choose the right cage?" first. These orders are tagged on the order card, counted in the report, and included in the full-data backup.

## Full-data backup and restore
In Reports > Export and backup, download a versioned CSV containing all orders, workdays, app settings, and the current open order. The file stores each record as JSON and is intended for backup and restore, not spreadsheet reporting. To restore, select a Pick Track backup CSV and review its record counts. Confirming replaces all data saved by the app on this device. Invalid or unsupported files are rejected before any data is changed.
