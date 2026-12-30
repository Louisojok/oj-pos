# Real-device test checklist — OJ Electronics POS

Use this checklist on the real shop devices before staff use the app for live sales. It covers the three areas that cannot be tested in a build sandbox:

1. PWA install on **Android** (Chrome) and **Windows** (Chrome or Edge).
2. **Offline sales** and **reconnect sync**, including no duplicates and Sync Center.
3. **80 mm thermal** and **A4** receipt printing.

Do every step on a test copy of the data (a spare database, or before the shop starts real use). Write the date and result in the sign-off table at the end. If a step fails, note the device, browser version and the exact message.

## 0. Before you start

- [ ] The app is served over **HTTPS** (for example the Render URL). Browsers allow PWA install, service worker and offline mode only on HTTPS or on `http://localhost`.
- [ ] You can sign in as the owner (or a manager) and as the shop attendant.
- [ ] The device is connected to the internet and has enough free storage.
- [ ] Test products exist (at least one with stock, one with a long name, one with zero stock) and at least one customer exists.
- [ ] The 80 mm thermal printer driver is installed on the Windows computer and a test page prints from Notepad or the printer's own tool. Know the printer's paper setting name (for example “Roll 80 x 297 mm” or “80(72) mm”).
- [ ] The A4 printer or “Microsoft Print to PDF” works.
- [ ] For the Android tests, know how to turn on **Airplane mode** (quick settings).

Production start on a test server (one process, serves the built app and the API):

```bash
npm ci
npm run build
NODE_ENV=production BACKUP_ENCRYPTION_KEY="<test key>" PGLITE_DIR=./data/test-pg BACKUP_DIR=./backups-test PORT=3000 npm start
```

For a phone on the same Wi-Fi, HTTPS is still needed to install the PWA. Use the hosted (HTTPS) URL, or a tunnel with HTTPS.

## 1. Install on Windows (Chrome and Edge)

Chrome and Edge use the same manifest and service worker.

1. Open the app URL in **Chrome** (or **Edge**).
2. Check that the browser shows the install control:
   - Chrome: the install icon (a monitor with a down arrow) at the right of the address bar, or menu → **Cast, save and share → Install page as app**.
   - Edge: the install icon in the address bar, or menu → **Apps → Install this site as an app**.
   - If no install control appears, hard-reload once (Ctrl+Shift+R), wait 5 seconds, and check again. Also check that the address is `https://`.
3. Click install, keep the name **OJ Electronics POS** (or OJ POS), and confirm.
4. Open the installed app from the Start menu or the desktop/Start shortcut.
5. Sign in. Wait until the header shows **ONLINE** and the Dashboard lists products (the first sync is finished).
6. Close the app window completely. Disconnect Wi-Fi / unplug the network cable (or turn off the adapter). Open the installed app again.

Pass criteria:

- [ ] The app opens in its own window (no address bar, no browser tabs).
- [ ] The icon in the Start menu and taskbar is the orange OJ mark on a dark background (not a generic globe or blank icon).
- [ ] With no network, the app still opens to the sign-in screen or the signed-in Dashboard (not the browser “No internet” page).
- [ ] Closing and reopening the window while offline keeps the signed-in session and the local data.

## 2. Install on Android (Chrome)

1. Open the app URL in **Chrome** on the phone or tablet.
2. Sign in once, and wait for **ONLINE** and the Dashboard data. Do this on Wi-Fi.
3. Open the Chrome menu (three dots) and tap **Install app** (or **Add to Home screen → Install**). If only **Add to Home screen** appears, the page is not installable yet: reload, wait 10 seconds, and try again. Check that the URL is HTTPS.
4. Confirm the name **OJ POS** / **OJ Electronics POS**. The icon is added to the home screen / app drawer.
5. Close Chrome. Open the app from the home-screen icon.
6. Sign in if asked (it should already be signed in). Confirm the header shows **ONLINE**.
7. Swipe the app away from recent apps. Turn on **Airplane mode** (keep Wi-Fi off too). Open the app from the home-screen icon.

Pass criteria:

- [ ] The installed app opens full screen, without the Chrome address bar.
- [ ] The home-screen icon is the OJ mark (not a generic Chrome shortcut icon) — a plain shortcut still opens the site but does not count as an install.
- [ ] With Airplane mode on, the app opens from the icon, keeps the signed-in user, and shows **OFFLINE** in the header (not an error page).
- [ ] If the app was **never** opened online before going offline, it shows the “This device has not been set up yet” message. That is expected: the first sign-in and first sync need internet.

## 3. Offline sales and reconnect sync

Use the **shop attendant** account for the offline sale, and a second device (or the owner in a private browser window) to watch the server.

**On the offline device**

1. While online, open **Point of Sale** and open a cash session with a counted opening balance (for example UGX 50,000). Wait for **ONLINE**.
2. Turn off the internet: Android → Airplane mode; Windows → turn off Wi-Fi or unplug the network. The header pill changes to **OFFLINE** within a few seconds.
3. Sell two items, one paid by cash and one split cash + mobile money. Confirm the receipt opens, print or close it.
4. Record a customer (with a phone number), adjust stock by −1 (damaged), and record a cash expense (if the attendant has the permission; otherwise use the owner account offline).
5. Check **Sales**: the sale is listed. Check the receipt again from **Sales → open the sale → Print**. Check **Products / Inventory**: stock is lower by the sold quantity. Check **Cashbook**: the cash and mobile money amounts are listed.
6. Reload the app (Windows: Ctrl+R; Android: close the app and reopen it from the icon) while still offline. Confirm the sale, the customer and the stock change are still there, the receipt can still be opened, and the pill still shows **OFFLINE**.
7. Open **Sync Center**. Confirm the pending list shows every change from steps 3–4, with the count in the pill (PENDING).
8. Try **Reports**. A clear message should say reports need internet. This is expected.
9. **Now reconnect.** Turn the internet back on.

Pass criteria:

- [ ] The pill changes to **SYNCING** and then **ONLINE** (or **ERROR** with a reason in Sync Center — then read the reason).
- [ ] **Waiting to send** in Sync Center is 0 and **Needs review** is 0.
- [ ] Pull down / wait one sync interval on the second device. The sale, customer, stock adjustment and expense appear there with the same receipt number.
- [ ] On the second device, stock dropped by the sold quantity **once** (not twice). The sale is listed once in **Sales**.
- [ ] If the internet drops again in the middle of a sync, the pill returns to **PENDING** / **OFFLINE** and the same changes still sync once when the connection is stable. No duplicate sale, payment or expense appears.
- [ ] The operator who made the offline sale stays signed in after reconnect (no forced logout) and the header shows **ONLINE**.

**Extra offline checks (do at least the first two)**

- [ ] **Short closure:** experience a brief network drop during a sale (for example turn off Wi-Fi for 10 seconds and back on). The sale still completes and syncs.
- [ ] **Offline credit request:** as the attendant offline, submit a credit sale request. It stays **Awaiting approval**. Reconnect, sign in as owner on the owner device, approve it in **Credit → Credit approvals**. Stock drops once, the debt appears, and the attendant device shows the sale as Completed after sync.
- [ ] **Conflict:** with both devices offline, sell the last unit of a product on both. Reconnect. The device that syncs second shows an item in **Needs review** with a reason (for example not enough stock). Retry, Force (owner only, when allowed) or Discard work as described, and the message is easy to understand.
- [ ] **Different employee signs in:** offline, employee A makes a sale. Before it syncs, employee A signs out and employee B signs in while online. The sale must **not** be sent under employee B. Sync Center shows a message that changes saved by another employee are waiting. Sign in again as employee A while online; the sale syncs.
- [ ] **Close session offline:** close the cash session offline with a counted amount. Reconnect. The session closes on the server with the same counted cash and variance; an owner approval request appears if the variance needs approval.
- [ ] **Do not clear data while pending:** the warning in Sync Center and the sign-out dialog is visible and correct (never lose a pending sale by clearing browser data).

## 4. Receipt printing — 80 mm thermal

Setup: **Settings → Receipt & tax → Receipt paper = 80 mm thermal roll**. In **Settings → Business profile**, add a logo and turn on **Show logo on receipts** to test the logo too.

1. Make a test sale from the POS with three items: one with a long name, one with a long SKU, and a quantity above 1. Include a discount (as manager/owner) and, if tax is on, check the tax line.
2. In the receipt window choose **80 mm**, then **Print receipt**.
3. In the browser print dialog:
   - **Destination:** the thermal printer.
   - **Paper size:** 80 mm roll / the printer's 80 mm paper (for example “Roll 80 x 297 mm” or “80(72) mm”). If the printer is set to A4/Letter, the receipt is printed small on a big page or clipped.
   - **Margins:** None or Minimum. **Scale:** 100% (or “Default”). **Headers and footers:** off (Windows) / uncheck (Chrome).
   - Print.
4. Repeat from **Sales → open the sale → Print receipt** (reprint).

Pass criteria:

- [ ] The receipt prints on the 80 mm roll, about one receipt wide, with no text cut off at the right edge.
- [ ] Business name, address, phone, receipt number, date/time, cashier, items with quantity and price, subtotal, discount, total, payment lines and footer are all readable.
- [ ] The logo (if enabled) is sharp and not stretched; without a logo, the header still looks right.
- [ ] A long product name wraps onto two lines; it does not push the price column off the paper.
- [ ] The page does not print a second blank page with just the browser header/footer. If it does, check that headers and footers are off and margins are None.
- [ ] The paper feeds to the end of the receipt. (Some printers add extra feed; set the printer's own “paper cut / feed” setting on the printer, not in the browser.)
- [ ] The receipt is readable under shop light, not faint. If it is faint or too small, adjust the printer's darkness/speed setting.
- [ ] A credit request receipt shows the “CREDIT SALE — WAITING FOR OWNER APPROVAL” banner; an approved credit sale shows “Balance on credit”.
- [ ] Printing works with the device in **Airplane mode / offline**.

If the browser prints the whole app page instead of the receipt, or nothing happens, allow pop-ups for this site and try again. On Android, “Print receipt” opens the receipt in a new Chrome tab; tap the three-dot menu → **Share → Print** (or the printer icon) if the print screen does not open by itself.

## 5. Receipt printing — A4 and PDF

Setup: use a sale with the same items as above. Keep **Receipt paper** on 80 mm if that is the normal shop setting, and switch to **A4** in the receipt window for this test.

1. In the receipt window choose **A4**, then **Print receipt**.
2. In the print dialog choose the A4 printer, or **Save as PDF** / **Microsoft Print to PDF**. Paper A4, margins Default, scale 100%.
3. Also test **Sales → open the sale → PDF** (downloads an A4 PDF file), and open the downloaded file.
4. Make a second sale with 30 or more item lines (or use an existing large sale) and print it on A4 to test page breaks.

Pass criteria:

- [ ] The A4 receipt uses the full width of the sheet with a clean header block, item table, totals and footer. Nothing is clipped at the edges.
- [ ] The item table header repeats on page 2 for a long sale; rows are not split across pages.
- [ ] The PDF file opens in a PDF viewer and shows the same content; the file name contains the receipt number.
- [ ] From **Cashbook → Print session summary** and **Customers → Print statement**, printing on A4 also works (page margins look right).
- [ ] A4 printing and the PDF download work offline (on Android the PDF saves to Downloads).

## 6. After the test

- [ ] Delete the test database or restore the pre-test backup on the test server, so test sales, the test customer and adjusted stock are not in the real shop records.
- [ ] On each test device, keep the installed app only after the checklist passes. If you uninstall and reinstall, sign in online once so the device downloads fresh shop data.
- [ ] Change the owner password and remove demo accounts before live use (see DEPLOYMENT.md).
- [ ] Set the shop printer as the default printer on the Windows computer so staff do not pick the wrong one.

## 7. Sign-off

| Device (make / model) | OS and browser version | Check (install / offline sync / 80 mm / A4) | Result (Pass / Fail) | Date | Tester |
| --- | --- | --- | --- | --- | --- |
|  |  |  |  |  |  |
|  |  |  |  |  |  |
|  |  |  |  |  |  |

Record every failed step with the message shown on screen, then fix it before the shop depends on the app.

## 8. What was changed for device use (29 December 2026)

These changes were made in the code and checked by type-check, production build and automated tests. They have **not** been tried on a real phone, computer or printer in this workspace.

- **Printing:** the hidden print frame is now off-screen (not 0 x 0), waits for the logo image to load (up to 1.5 seconds), and stays alive until the print dialog closes (`afterprint`, up to 3 minutes) instead of being removed after 2 seconds. On Android the receipt opens in a small window for printing, with a window fallback if the frame cannot print. Thermal page margins were reduced to 2 mm with a 72 mm content width, and table rows avoid page breaks.
- **PWA install:** manifest `id` added and duplicate precache entries removed; the Apple touch icon link now points to the 180 px `apple-touch-icon.png`; service worker navigation fallback ignores `/api/` paths.
- **Offline data:** after sign-in the app asks the browser for persistent storage, so the browser is less likely to clear the offline database when the device is low on space.
- **Reconnect sync:** only changes saved by the signed-in employee are pushed. If another employee's changes are waiting on the device, sync stops with a clear message instead of sending them under the wrong account.

See `TESTING.md` for the automated checks that were run after these changes.
