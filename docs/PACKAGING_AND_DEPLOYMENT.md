# Packaging and deployment

How to build the installers, what the installed app does by itself, and what to do when you're called for support.

The shop owner never installs a database (the app keeps its records in one SQLite file of its own), edits a settings file or runs a command. They double-click the installer, set up their owner account and shop details once, and use the app.

## 1. Building the installers (on the build computer)

You need:
- Windows 10 or 11 (64-bit);
- Node.js 22.12 or later.

No database server is needed on the build computer or in the installer.

```powershell
npm install
npm run package:drug --workspace @pos/desktop    # MedStock Drug Store Setup <version>.exe
npm run package:agro --workspace @pos/desktop    # AgroStock Agro-Chemicals Setup <version>.exe
npm run package:super --workspace @pos/desktop   # MartStock Supermarket Setup <version>.exe
```

The installers are written to `apps/desktop/release/<edition>/`. Add `:dir` (`package:drug:dir`) for an unpacked folder you can run without installing, which is quicker for testing.

Each run does these steps (step 4 ends with `scripts/after-pack.cjs`, which copies the local service's Prisma client into the app and stops the build if it is missing):

1. Generates the Prisma client.
2. Builds everything.
3. Bundles the local API into one file, with Prisma's Windows engine (it reads SQLite files directly).
4. Runs electron-builder (the installer is about 40 MB smaller than with MySQL).

**Before each release:**
- Raise `version` in `apps/desktop/package.json`. It shows in Settings → About and in the installer's name.
- **Google Drive backup:** set `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET` on the build computer, either in its environment or the root `.env`. Only those two values are read from `.env`, and they're never printed. Without them, the Drive option shows "not configured".
- **Code signing:** without a certificate, Windows SmartScreen warns about an "unknown publisher" the first time the installer runs, and the user clicks *More info → Run anyway*. To remove the warning, buy a code-signing certificate and set `CSC_LINK` and `CSC_KEY_PASSWORD` before packaging; electron-builder signs automatically.
- **Publisher name:** Chorvex POS (`author.name` in `apps/desktop/package.json`). It shows in Windows' *Installed apps*, and as the copyright in the installer and in Settings → About.
- **Logo:** the official Chorvex POS logo is `apps/desktop/build/brand/chorvex-pos-logo.png`. If it changes, replace that file and run `npx electron scripts/make-brand.cjs` in `apps/desktop`. That makes:
  - the installer's side picture (`build/installer-sidebar.bmp`, 164 × 314);
  - the square mark (the logo's oval with the cart): the program, taskbar and installer icon (`build/icon-chorvex.png`) and the sidebar mark, the same in every edition;
  - the copy shown in the app (sign-in screens, the start-up and "Setting up…" window, Settings → About).

### Licences

The installer no longer ships MySQL. SQLite is in the public domain; it comes inside Electron's Node.js and Prisma's engine.

## 2. Installing at a shop

1. Run `MedStock Drug Store Setup <version>.exe` (or the AgroStock or MartStock one). A short installer with the Chorvex POS logo opens: click **Install**, then **Finish**; there is nothing to choose. It installs for the current Windows user, needs no administrator rights, creates Desktop and Start-menu shortcuts, and opens the app.
2. The app opens and shows **"Preparing your shop records…"** for a few seconds while it creates its database file.
3. The owner creates their account, then fills in **Settings → Business** (name, address and phone print on receipts).
4. Recommended: **Settings → Backup.** Set a recovery password (it's needed to restore on another computer) and connect Google Drive.

## 3. What happens by itself

| Moment | What the app does |
|---|---|
| First start | Creates its database file, `%APPDATA%\MedStock\database\drug-store.db` (`AgroStock\…\agro-chemicals.db`, `MartStock\…\supermarket.db`), with every table. |
| Every start | Opens the file and checks it is up to date. Opens the window. |
| After an update is installed | Keeps a copy of the file (`database\pre-update`, newest 3 kept), then applies the new database changes, each in one transaction, then opens. |
| An update's database change fails | The change is undone (the file is exactly as it was; the copy is kept too), shows *"The update could not be finished. Your records are safe…"* and closes. Nothing is half-changed. |
| An older version installed over newer records | Refuses to open (*"Please install the latest version"*). Nothing is changed. |
| Records from the earlier MySQL version are found and not yet brought across | Refuses to open (*"Your records need to be brought across"*). Nothing is changed; support runs the migration tool (see below). |
| The local service stops unexpectedly | Starts it again. The owner signs in again. |
| The app is opened twice | The open window comes to the front. |
| The computer loses power or the app is forced closed in the middle of a sale | Nothing is half-recorded: at the next start the unfinished sale is simply not there, and the stock is as it was. Completed sales are all kept. |
| The app is closed | Shuts down the local service, which closes the database cleanly. |
| The disk is nearly full | The sidebar shows *Disk space low* (under 1 GB) or *Disk almost full* (under 200 MB). A sale that cannot be saved because the disk is full is refused with a plain message; nothing is half-saved. |
| The app's built-in SQLite is missing or broken (a damaged installation) | Refuses to open (*"Please reinstall …"*). The records are not opened. |
| AppData is on a network drive (folder redirection, a mapped drive) | Refuses to open (*"Your records cannot be kept on a network drive"*). Nothing is changed. |
| Uninstall | Removes the program only. The shop's records and backups stay in `%APPDATA%`. |

Shop settings (business details, receipt layout, sales and inventory preferences) are kept in the database, so they're included in every backup and survive a reinstall or a move to a new computer.

**Testing a build:** start it from a folder **outside** this repository (for example a copy in %TEMP%), or install it. From inside the repository Node finds the project's own `node_modules`, which hid a missing Prisma client in every installer until 2026-11-28.

## 4. Before giving an installer to a shop

**Test on a clean Windows computer** (not yet done for 0.2.0). Use a computer, or a Windows Sandbox / virtual
machine, that has never had Node.js, the repository or a POS app:
1. Run the installer; check the Welcome and Finish pages and that the app opens by itself.
2. Create the owner, add two products (one with a photo in MartStock), receive stock, sell for cash and MoMo,
   print a receipt, look at Sales History and the reports.
3. Set a recovery password, make a backup, restore it, and check the data and photos.
4. Close and reopen the app; restart the computer and reopen it.
5. Check `%APPDATA%\<app>\logs\app.log` for errors.

Windows Sandbox (Windows 10/11 Pro) is the quickest clean computer: *Turn Windows features on or off → Windows
Sandbox* (administrator, one restart), then copy the installer in.

**Code signing** (not yet done): without a certificate, SmartScreen warns about an "unknown publisher". Buy an
OV or EV code-signing certificate in the publisher's name (Chorvex POS), then set `CSC_LINK` (the .pfx file) and
`CSC_KEY_PASSWORD` on the build computer before packaging; electron-builder signs the installer and the app.

## 5. Support

Everything you need is in the app's data folder: **`%APPDATA%\MedStock`** (Drug Store), **`%APPDATA%\AgroStock`** (Agro-Chemicals) or **`%APPDATA%\MartStock`** (Supermarket).

| File | What it shows |
|---|---|
| `logs\app.log` | Start-up steps, updates, restarts and errors, in plain sentences |
| `logs\api.log` | The local service's log (JSON). Passwords, tokens and secrets are never written. |
| `database\<edition>.db` | The shop's records (with `-wal` and `-shm` beside it while the app runs: never delete or copy them by hand) |
| `database\pre-update\` | Copies of the records file taken before each update |
| `uploads\products\` | Product photos (MartStock), named by their checksum; included in backups |
| `database\data`, `database\snapshots\` | Only on computers that ran the MySQL version: its records, kept untouched |

Backups are in `%APPDATA%\MedStock-AgroStock\backups` (separate from the app, kept on uninstall). Restoring is in **Settings → Backup**.

**Moving to a new computer:** install the app, set up a temporary owner, then restore the latest backup with the recovery password (Settings → Backup → Restore). Records, owner account, shop settings and product photos come back together.

**A computer that ran the MySQL version** (before 2026-11-28): the new version will not open until its records are brought across. With the app closed, on the support computer or the shop's:
1. Keep a copy of the whole `%APPDATA%\<app>\database` folder somewhere safe.
2. Start that version's MySQL on a **copy** of `database\data` and run the migration tool against it, with the target `%APPDATA%\<app>\database\<edition>.db` ([DATABASE.md](DATABASE.md#bringing-mysql-data-across)). The tool only reads MySQL and checks the copy row by row, with stock and money totals, before it is used.
3. Open the app. The MySQL folders stay where they are, unchanged; delete them only once the shop is happy (and a new backup has been made).
