# Packaging and deployment

How to build the installers, what the installed app does by itself, and what to do when you're called for support.

The shop owner never installs MySQL, edits a settings file or runs a command. They double-click the installer, set up their owner account and shop details once, and use the app.

## 1. Building the installers (on the build computer)

You need:
- Windows 10 or 11 (64-bit);
- Node.js 22.12 or later;
- MySQL Server 8.4 installed. Its files are copied into the installer; the default location is `C:\Program Files\MySQL\MySQL Server 8.4`, or set `MYSQL_HOME` to another folder;
- the Visual C++ 2015–2022 runtime, which MySQL's installer adds.

```powershell
npm install
npm run package:drug --workspace @pos/desktop    # MedStock Drug Store Setup <version>.exe
npm run package:agro --workspace @pos/desktop    # AgroStock Agro-Chemicals Setup <version>.exe
```

The installers are written to `apps/desktop/release/<edition>/`. Add `:dir` (`package:drug:dir`) for an unpacked folder you can run without installing, which is quicker for testing.

Each run does these steps:

1. Generates the Prisma client.
2. Builds everything.
3. Bundles the local API into one file, with Prisma's Windows engine.
4. Copies the parts of MySQL the app needs (about 105 MB).
5. Runs electron-builder.

**Before each release:**
- Raise `version` in `apps/desktop/package.json`. It shows in Settings → About and in the installer's name.
- **Google Drive backup:** set `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET` on the build computer, either in its environment or the root `.env`. Only those two values are read from `.env`, and they're never printed. Without them, the Drive option shows "not configured".
- **Code signing:** without a certificate, Windows SmartScreen warns about an "unknown publisher" the first time the installer runs, and the user clicks *More info → Run anyway*. To remove the warning, buy a code-signing certificate and set `CSC_LINK` and `CSC_KEY_PASSWORD` before packaging; electron-builder signs automatically.
- **Publisher name:** change `author.name` in `apps/desktop/package.json` to your business name. It shows in Windows' *Installed apps*.

### Licence of the bundled MySQL

MySQL Community Server is GPL-2.0 software. The installer ships it unchanged, as a separate program, with its `LICENSE` file (`resources/mysql/LICENSE`). Before selling the product commercially, have the licensing checked.

## 2. Installing at a shop

1. Run `MedStock Drug Store Setup <version>.exe` (or the AgroStock one). It installs for the current Windows user, needs no administrator rights, and creates Desktop and Start-menu shortcuts.
2. The app opens and shows **"Setting up for the first time…"** for about a minute while it creates its own database.
3. The owner creates their account, then fills in **Settings → Business** (name, address and phone print on receipts).
4. Recommended: **Settings → Backup.** Set a recovery password (it's needed to restore on another computer) and connect Google Drive.

## 3. What happens by itself

| Moment | What the app does |
|---|---|
| First start | Creates its own MySQL database in `%APPDATA%\MedStock\database` (or `AgroStock`) with a random password protected by Windows, then creates every table. |
| Every start | Starts MySQL on a free port reachable only from this PC. Checks the database is up to date. Opens the window. |
| After an update is installed | Stops MySQL, copies the database folder (`database\snapshots`, newest 2 kept), applies the new database changes, then opens. |
| An update's database change fails | Puts the copy back exactly as it was, shows *"The update could not be finished. Your records are safe…"* and closes. Nothing is half-changed. |
| An older version installed over newer records | Refuses to open (*"Please install the latest version"*). Nothing is changed. |
| MySQL stops unexpectedly | Starts it again; the sidebar shows *Reconnecting…* meanwhile. |
| The local service stops unexpectedly | Starts it again. The owner signs in again. |
| The app is opened twice | The open window comes to the front. |
| The app is closed | Shuts down the local service, then MySQL, cleanly. |
| Uninstall | Removes the program only. The shop's records and backups stay in `%APPDATA%`. |

Shop settings (business details, receipt layout, sales and inventory preferences) are kept in the database, so they're included in every backup and survive a reinstall or a move to a new computer.

## 4. Support

Everything you need is in the app's data folder: **`%APPDATA%\MedStock`** (Drug Store) or **`%APPDATA%\AgroStock`** (Agro-Chemicals).

| File | What it shows |
|---|---|
| `logs\app.log` | Start-up steps, updates, restarts and errors, in plain sentences |
| `logs\api.log` | The local service's log (JSON). Passwords, tokens and secrets are never written. |
| `database\mysql-error.log` | MySQL's own log |
| `database\snapshots\` | Copies taken before each update |
| `database\data-failed-update-*` | The database as a failed update left it, kept for investigation |

Backups are in `%APPDATA%\MedStock-AgroStock\backups` (separate from the app, kept on uninstall). Restoring is in **Settings → Backup**.

**Moving to a new computer:** install the app, set up a temporary owner, then restore the latest backup with the recovery password (Settings → Backup → Restore). Records, owner account and shop settings come back together.
