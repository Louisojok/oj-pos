# User manual — OJ Electronics POS

This manual is for the owner, manager and shop attendant. It explains the daily work: selling, credit, stock, purchases, expenses, cash, reports and receipts. Screens use UGX (Uganda Shillings) and the business name **OJ ELECTRONIC AND PHONE ACCESSORIES**, Alero Town Board, Nwoya District.

## 1. Signing in and installing the app

1. Open the shop URL in Chrome or Edge on a Windows computer, or Chrome on an Android phone or tablet. The address must start with `https://`.
2. Enter your email and password, then tap **Sign in**.
3. **Windows:** click the install icon at the right of the address bar (Chrome) or choose **Apps → Install this site as an app** (Edge). The app then opens in its own window and appears in the Start menu.
4. **Android:** open the browser menu (three dots) and tap **Install app** (or **Add to Home screen → Install**). Open the app from its home-screen icon.
5. The first sign-in needs internet. Wait until the top bar shows **ONLINE** and the Dashboard lists products. After that, the app works without internet.
6. Close and reopen the installed app while online at least once before you depend on it offline. Do not clear the browser data or uninstall the app while changes are waiting to sync.

If you forget your password, ask the owner to reset it in **Employees & Roles**. You must change it after signing in.

To change your own password: open the account menu (top-right) → **Change password**.

## 2. Reading the sync status

The top bar shows connection and sync status at all times:

| Status | Meaning |
| --- | --- |
| **ONLINE** | Connected. All changes on this device have reached the server |
| **OFFLINE** | No internet. Keep selling. Everything is saved on this device |
| **SYNCING** | Changes are being sent and fresh data is being downloaded |
| **PENDING** | Some changes are still waiting to be sent |
| **ERROR** | Some changes need attention. Open Sync Center |

The app syncs by itself about every 20 seconds and when the internet returns. You can also tap the status pill to open **Sync Center**.

**Sync Center** shows:
- Pending changes (outbox) and failed or conflicting changes (issues).
- For each issue: the reason, and buttons to **Retry**, **Force apply** (conflicts only, and only if you have permission) or **Discard**.
- Do not discard a change unless you are sure it is not needed. A discarded sale is not recorded on the server.

Rules to remember:
- Never delete the app or clear browser data while changes are PENDING.
- If two devices change the same record, the second change may be flagged as a conflict. Read the message in Sync Center and decide: retry after checking the record, force where allowed, or discard.
- Sales stock and prices are checked again on the server. A sale can be refused if stock ran out on another device.

## 3. Dashboard

The Dashboard opens after sign-in for roles with **dashboard.view**. It is calculated from the shop data on this device, so it works offline. It shows today's sales and profit, week and month totals, cash in the drawer, stock value, customer debts, supplier balances, low-stock products, best sellers, sales by employee and sales by payment method. Use the quick links to open the POS, add a product, or view reports.

The sales chart has **7 days** and **30 days** buttons. Refunded sales are not counted as sales.

**Find anything fast.** Press **Ctrl+K** (or **Cmd+K** on a Mac), or use the search box in the top bar. Type a page name, product, customer or receipt number, then press Enter. This works offline with the data on this device.

## 4. Point of Sale (POS)

The POS is the selling screen. Each sale follows these steps:

1. **Open a cash session** (first sale of your shift). If you have no open session, the POS asks you to open one with the counted opening cash in the drawer. The session belongs to you.
2. **Add products.** Search by product name, SKU or barcode, or tap a product in the grid. You can also scan a barcode with a USB barcode scanner or the phone camera where the browser supports it.
3. **Adjust the cart.** Change quantity, remove a line, or tap a line to change its price if you have the price-override permission. A discount needs the **sales.discount** permission. The app refuses discounts and price changes you are not allowed to make, both here and on the server.
4. **Choose the sale type.**
   - **Normal sale (paid now):** choose a customer if needed (optional), then add one or more payments: cash, mobile money, bank, or a split of them. The payment total must equal the amount payable.
   - **Credit sale:** select a registered customer (add one with the quick-add button if needed), add any up-front payments, set the due date if needed, and submit the credit request. The sale is saved as **Awaiting approval**. Stock is not taken and no cash is recorded until the owner approves it.
5. **Complete the sale.** When the sale succeeds, the receipt window opens. Choose **Print** (80 mm or A4, as set in Settings), or **Download PDF**. You can reprint any sale later from **Sales**.

Notes:
- Stock is reduced at the moment a normal sale completes, and at the moment the owner approves a credit sale.
- The cashbook records the amount paid now. Credit is never counted as cash received.
- To avoid double sales, wait for the receipt window after tapping **Complete sale**.
- If the internet is down, the sale is saved on the device and shows as pending. The receipt is still available.
- **Quick cash:** with one cash payment row, tap **Exact** or a note value (for example 20,000). The change due is shown before you complete the sale.
- **Holding a sale:** tap **Hold** above the cart, give it a label (for example the customer's name), and the cart is parked. Serve the next customer. Tap a held sale under **Held sales** to put it back in the cart. Payment rows start fresh when a sale is held or resumed. Held sales stay in this browser for the signed-in employee only; they are not sales yet, so they do not change stock or the cashbook.
- **Keyboard:** **F2** jumps to the scan box. **F9** completes the sale.

### Refunds

A refund reverses a **completed** sale in full. Your role needs the **Refund a sale** permission (`sales.refund`). The owner has it. The owner can give it to a manager in Employees & Roles.

1. Open **Sales & Receipts** and find the receipt.
2. Tap **Refund** on the sale.
3. Check the amount to pay back. If money is owed, choose how the customer is paid back (cash, mobile money or bank).
4. Type the reason, then tap **Refund**.

What happens:
- All items in the sale go back into stock.
- Any unpaid part of a credit sale is cancelled, and the customer's debt goes down by that amount.
- The shop pays back only the money the customer actually paid. It is recorded as money out of the chosen channel in your cash session. A session opens automatically if you do not have one.
- If the customer has not paid anything yet (a fully unpaid credit sale), no money is paid back. No payment method is asked for and no cashbook entry is made.
- The sale keeps its receipt number and shows as **Refunded**. It is no longer counted in sales or profit. The credit sale shows as **Cancelled**, not Paid. The reason is kept on the sale, on the receipt and in the audit log.
- A refund cannot be undone. A second refund of the same sale is refused.
- Refunds work offline like other changes and sync when the internet returns.

## 5. Credit sales and debt recovery

Every new credit sale needs the owner's approval. The attendant cannot approve it.

**Who requests:** any role with **credit.request** (attendants and managers by default).
1. Open the POS (or the credit request form from the Credit page).
2. Select the customer. If the customer has a credit limit, the request shows the outstanding balance, the limit and a warning if the limit will be exceeded.
3. Add products, optional up-front payment and due date, then submit.
4. The request appears in **Credit → Credit approvals** for the owner. The sale shows **Awaiting approval** in Sales.

**Who approves:** the owner only, in **Credit → Credit approvals**.
- The owner sees the customer, items, total, up-front payment, credit amount, current debt, credit limit and due date.
- **Approve** completes the sale, takes stock, records the debt and the cash already paid. If the amount is above the credit limit, the owner can choose to override the limit.
- **Reject** cancels the request and records the reason. Stock is not changed and no debt is created.
- The owner can approve from a phone even while offline; the decision syncs and is checked again on the server.

**Repayments:** open **Credit → Debtors & credit sales**, choose the customer/credit sale and record a repayment with method (cash, mobile money, bank) and reference. A partial repayment is allowed. The balance goes down and the cashbook records the money received. A role with **credit.repay** can receive repayments. Overpaid amounts are refused.

**Statements and history:** open **Customers**, select a customer to see purchases, credit sales, repayments, balance and statement printing. Overdue credit sales are highlighted.

## 6. Products

Open **Products** to see all products (paginated, searchable and filterable by category, brand and status).
- **Add product:** name and selling price are required; other fields are optional (product code, SKU, barcode, category, subcategory, brand, model, description, purchase price, wholesale price, initial stock, minimum stock level, unit, supplier, image, warranty, status, custom fields).
- **Edit:** changes sync to all devices. Changing a selling price needs **sales.price_override** or owner role; managers without that permission cannot change prices. Purchase and selling price changes are audited.
- **Archive / restore:** archived products stay in old sales and reports but cannot be sold. Prefer archive to permanent delete.
- **View:** product details include current stock, prices, movement history and custom fields.
- **Import from Excel:** download the template, fill it in, upload it. The app checks every row first and shows errors before saving valid rows.
- **Export to Excel:** downloads the current product list.

## 7. Categories, subcategories and custom fields

Open **Categories** (permission **categories.manage**). There are three tabs:
- **Categories:** add, edit, activate/deactivate and delete categories when unused. Each shows how many products it has.
- **Subcategories:** add, edit and remove subcategories under a category.
- **Custom product fields:** owner only. Define extra fields such as phone compatibility, colour, storage capacity or solar panel wattage. Choose a type (text, number, yes/no, select), a list of options for select fields, and whether the field is active. Active fields appear on the product form for that category or for all products.

## 8. Inventory

Open **Inventory** (permission **inventory.view**).
- **Stock levels:** each product's quantity, minimum level, stock status (in stock, low, out of stock) and estimated value. Search and filter, including low-stock products.
- **Stock movements:** the full stock ledger — every sale, purchase, purchase return, adjustment, stocktake and reversal, with date, quantity, cost, reference, note and user.
- **Adjust stock** (permission **inventory.manage**): choose a type — `Correction / other`, `Damaged / lost`, or `Customer return` — and enter a positive quantity to add stock or a negative quantity to remove it. The app enforces the sign for damage and returns.
- **Stocktake:** enter the counted quantity for a product. The difference is posted automatically as a stocktake movement.
- Negative stock is refused unless the owner enabled **Allow negative stock** in Settings.

## 9. Suppliers and purchases

Open **Suppliers** to register and edit suppliers, see what the shop owes each supplier and record supplier payments.

Open **Purchases** (permission **purchases.view** / **purchases.manage**):
- **Record a purchase:** pick the supplier (needed if any part is unpaid), the items, quantity and unit cost, paid now and payment method. Saving adds stock, updates the weighted-average cost, increases the supplier balance by the unpaid part and records the cash paid in the cashbook.
- **Purchase return:** open a purchase and return some or all of an item to the supplier. Stock goes down and the supplier balance is reduced.
- **Supplier payments:** pay part or all of what the shop owes. The payment goes to the cashbook.
- Two tabs show **Purchase history** and **Supplier payments**.

## 10. Expenses

Open **Expenses** (permissions **expenses.view** / **expenses.manage**).
- **Add expense:** category, description, amount, date, payment method (cash, mobile money, bank), responsible employee, reference number, notes, and an optional picture of the receipt.
- **Edit:** changes go through the audit trail and update the cashbook.
- **Reverse:** removes the expense from profit calculations and posts a reversing cashbook entry. Reversed expenses stay in the list under the **Reversed** tab; they are not deleted silently.
- Cash expenses paid from the drawer go into your open cash session and reduce expected cash.

## 11. Cashbook and cash reconciliation

Open **Cashbook**.
- **My session:** open your cash session with the opening cash. The panel shows expected cash in the drawer, broken down into cash sales, cash debt repayments, net cash expenses, cash supplier payments, withdrawals, deposits, mobile money and bank.
- **Cashbook entries:** every cash, mobile money and bank movement (sales, credit repayments, expenses, supplier payments, withdrawals, deposits, reversals). Roles with **cashbook.manage** can record a withdrawal (money taken out) or deposit (money put in), with channel, amount, description and date.
- **Close and reconcile** at the end of your shift: count the physical cash in the drawer and enter it. The app shows expected cash, counted cash, shortage (red) or surplus (green), and your note. Missing money or extra money smaller than the approved tolerance, or any mismatch as set by the business, can need owner approval. If it does, the session closes and the variance waits in **Credit → Cash reconciliations** for the owner (permission **cashbook.approve**). The owner approves or rejects there.
- The **Sessions & reconciliation** tab lists past sessions with expected, counted and variance amounts.

## 12. Reports and audit trail

Open **Reports** (permission **reports.view**). Reports come from the server and **need internet**. Choose a report, choose a date range (Today, Yesterday, This week, This month, Last month, Last 30 days, This year or a custom range), and tap **Run report**. Export with **CSV**, **Excel** or **PDF**.

The 19 reports:
- Sales: Daily Sales, Weekly Sales, Monthly Sales, Annual Sales
- Profit: Gross Profit, Net Profit, Expense Analysis
- Stock: Inventory Valuation, Stock Movement, Low-Stock Products
- Purchases: Purchase History, Supplier Balances
- Credit: Customer Credit, Customer Repayments
- Cash: Cashbook, Cash Reconciliation, Payment Method Reconciliation
- Staff: Employee Sales Performance
- Owner only: **Audit Trail** (also at `/audit`) — who did what and when: logins, sales, price changes, credit decisions, settings changes, backups, staff changes.

If you only have **audit.view** (owner), the Reports page shows the Audit Trail only.

## 13. Receipts and invoices

Receipts include the business name, location, logo (if enabled), contact details, receipt number, date and time, cashier, customer (if chosen), items with quantity and unit price, subtotal, discount, tax (if enabled), total, amount paid, balance due, payment details and the footer message.

- **Print:** opens the browser print window with the receipt formatted for 80 mm thermal roll or A4 paper. In the receipt window, choose **80 mm** or **A4** before you print. A4 receipts work as invoices.
  - **80 mm thermal:** choose the receipt printer, paper size 80 mm (or Roll), margins **None** or **Minimum**, scale **100%**, and turn off headers and footers. If the printer is set to A4, the receipt prints too small or is cut off.
  - **A4:** choose the A4 printer, or choose **Save as PDF** / **Microsoft Print to PDF** to keep a copy.
  - **Android:** the receipt opens in a new tab for printing. If the print screen does not open, allow pop-ups for the site, or use the browser menu → **Share → Print**.
  - On a Windows computer, set the receipt printer as the default printer so staff do not pick the wrong one.
- **PDF:** downloads an A4 PDF.
- **Reprint:** open **Sales**, find the sale and open its receipt again.
- Paper size, logo, tax line and footer are set by the owner in **Settings → Receipt & tax**.

## 14. Sync Center and troubleshooting

Open **Sync Center** from the status pill or the side menu.

| Problem | What to do |
| --- | --- |
| Status stays **OFFLINE** | Check Wi-Fi or mobile data. Keep working; changes are saved |
| Status stays **PENDING** | Check that the server URL is reachable. Tap **Sync now** |
| Sale refused: *Not enough stock* | Stock was sold on another device. Check stock, adjust if needed, then enter the sale again |
| Sale refused: *price changed* | The product price changed on another device. Go back to POS, reload the product and charge the current price (or force apply only if you are allowed to override) |
| *You do not have permission* | Your role does not include that action. Ask the owner |
| *Session expired* | Sign in again. Pending changes stay on the device until they sync |
| Page says internet is needed | Reports, Employees and Backups call the server directly. Reconnect and try again |

If the app shows an error screen, your data on the device is safe. Tap **Reload the app**. If the problem continues, open Sync Center after reload and report the message to the owner.

## 15. Quick daily routine

**Attendant**
1. Open the app. Check the status shows ONLINE or OFFLINE (not ERROR).
2. Open a cash session with opening cash.
3. Sell using POS. Print or save receipts. For credit, select the customer and submit the request; tell the customer it waits for owner approval.
4. Receive debt repayments in Credit.
5. At the end of the shift, count the cash drawer and close the session.

**Owner**
1. Check the sync status and **Sync Center** for issues.
2. Review **Credit → Credit approvals** and approve or reject requests.
3. Approve any **Cash reconciliations**.
4. Check the Dashboard and run the daily sales, cash reconciliation and low-stock reports.
5. Confirm a backup ran (Backups page).
