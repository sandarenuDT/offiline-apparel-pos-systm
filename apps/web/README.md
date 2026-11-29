# Darimac POS terminal

The web app is a device- and employee-authenticated register for the Darimac POS API. Start the API and enter the register's device token on the sign-in screen before using the POS.

The home screen is a dashboard with shortcuts to New Sale, Products, Inventory, Sales History, Customers, and Reports. Product and stock pages use the terminal's cached/API catalog. Sales reports summarize receipts cached on this register; server-side stock adjustments remain administrator-managed.

## Run locally

1. Configure the API environment and database as described in the repository README.
2. From the repository root, run database migrations and start the API:

   ```sh
   npm run db:migrate --workspace @darimac/api
   npm run dev --workspace @darimac/api
   ```

3. In another terminal, start the web app:

   ```sh
   npm run dev --workspace web
   ```

   Vite forwards `/api` requests to `http://localhost:8787` by default.

4. Open the Vite URL and enter the API address (if needed) and the device token issued for this register.
5. On a store with no employee accounts, create the first Admin account. Otherwise sign in with an employee username and password.

## Employee access

The first account created through a valid device token is an Admin. Admins can add employees, assign Admin or Cashier roles, deactivate accounts, and reset passwords from the Employees dashboard tile. Cashiers can take sales, manage customers, view receipts, and use the sync queue; product, inventory, report, settings, and employee-management views are restricted to Admins.

Employee sessions are tied to the register and expire after 12 hours. Sign out revokes the online session. API routes for catalog, customers, receipts, and sync require both the device token and an active employee session.

## Device token

The API requires a bearer device token for register identification. A fresh database seed prints the T1 and T2 device tokens once. If the database was already seeded and the token was not saved, an administrator must register a new device through the protected `/api/admin/devices` endpoint and save the returned token; the API stores only its hash. Apply database migrations before using employee sign-in so the `employees` and `employee_sessions` tables exist.

## Offline behavior

The register caches catalog, stock, customers, and receipts in this browser. After an employee has signed in online, this browser stores a salted PBKDF2 verifier (not the password) so that employee can unlock the register offline. Each employee's offline authorization expires with the 12-hour server session. Offline access is local to this browser profile and cannot be treated as server-side authorization. Sales can be queued locally while offline; reconnect and sign in again if the server session has expired before syncing. Keep the same browser profile and device token so cached data and the local queue remain available.

The **Percent** discount field accepts a normal percentage (0–100); the frontend converts it to the API's basis-point format. **Amount** discounts are entered in the store currency.
