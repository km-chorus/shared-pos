# Google Drive off-site backups: setup and use

Google Drive is an **extra, off-site copy** of the encrypted backups. It is optional. The POS keeps working fully offline without it, and local and USB backups (see [BACKUP_AND_RECOVERY.md](BACKUP_AND_RECOVERY.md)) are unchanged. If an upload fails, sales, stock and local backups carry on as normal.

What goes to Google Drive:

- Only the finished, **encrypted** `.posbk` backup files. They are encrypted with the recovery password before they leave the computer. A plain database dump is never uploaded, and Google cannot read the files.
- Daily, scheduled, manual and monthly backups. Safety copies made just before a restore stay on the computer.

What the app can see in Google Drive:

- Only files it created itself. It uses Google's narrowest file permission, `drive.file`. It cannot see, change or delete anything else in the Google account.

---

## 1. One-time setup by the installer (Google Cloud)

This is done once per business, by whoever installs the app. It needs a Google account. The business's own Google account is best, because that is where the backups will live. There is no charge for this.

1. Open <https://console.cloud.google.com/> and create a project, for example **Retail POS Backups**.
2. **Enable the Drive API.** Go to *APIs & Services → Library*, search for **Google Drive API** and choose **Enable**.
3. **Set up the consent screen.** Go to *APIs & Services → OAuth consent screen* (in newer consoles, *Google Auth Platform → Branding / Audience / Data access*):
   - User type: **External**.
   - App name: for example *MedStock Backups* or *AgroStock Backups*. Also give a support email and a developer contact email.
   - Scopes (*Data access*): add only `https://www.googleapis.com/auth/drive.file`. This is a non-sensitive scope, so Google does not need to review the app.
   - **Test users**: add the Google account that will hold the backups.
   - **Publishing status.** While the app is in **Testing**, Google ends the sign-in after **7 days**. The app will then show "Reconnect needed". For lasting access, choose **Publish app** to put it **In production**. Because only `drive.file` is used, no verification is needed. Google may show an "unverified app" notice, which the owner can accept for their own app.
4. **Create the sign-in client.** Go to *APIs & Services → Credentials → Create credentials → OAuth client ID*:
   - Application type: **Desktop app**.
   - Name: anything, for example *POS desktop*.
   - No redirect address is needed. The app uses Google's loopback method: it listens once on `127.0.0.1` at a random port during sign-in.
   - Copy the **Client ID**, which ends in `.apps.googleusercontent.com`. Also copy the **Client secret**. Google issues one for desktop clients, but it does not protect anything on its own: the protection comes from PKCE and the owner's own sign-in.
5. **Put them in the installation's `.env`**, never in the source code:

   ```dotenv
   GOOGLE_OAUTH_CLIENT_ID=1234567890-abcdefg.apps.googleusercontent.com
   GOOGLE_OAUTH_CLIENT_SECRET=<the client secret from step 4>
   ```

   Leave `GOOGLE_API_BASE_URL` unset. It exists only for the automated tests.

6. Restart the app.

Until steps 4 and 5 are done, *Settings → Backup & Restore → Google Drive* says **Not set up**. Nothing is connected or uploaded.

## 2. Connecting (the owner, in the app)

1. Set the recovery password first. Only encrypted backups are uploaded, so uploads wait until one is set.
2. Go to *Settings → Backup & Restore → Google Drive (off-site copy)* and choose **Connect Google Drive**.
3. The computer's **normal web browser** opens Google's sign-in page. Google forbids signing in inside an app window, and the browser keeps the Google password away from the app.
4. Sign in with the business's Google account and allow access. The browser then says *Google Drive connected*; close that tab.
5. The app shows **Connected**, the account and the folder. Existing backups start uploading in the background.

To stop, choose **Cancel sign-in** in the app or **Cancel** on Google's page. Nothing is changed.

The app keeps the lasting sign-in (the refresh token) only in a file protected by Windows (DPAPI, through Electron `safeStorage`). The page never sees it. If Windows protection is unavailable, the connection lasts for this session only, and the app says so.

## 3. Where backups go

```
My Drive
└── Retail POS Backups
    ├── Drug Store
    │   └── Daily Backups
    │       └── ds-daily-20261118-200000-ab12cd.posbk
    └── Agro-Chemicals
        └── Daily Backups
```

- Each edition uploads only into its own folder, and lists and restores only from it. A Drug Store installation never offers an Agro-Chemicals backup, and the reverse.
- These are normal, visible folders. The hidden "app data" area is **not** used, so the owner can see the backups in Google Drive and download them by hand if needed.
- The folders are recognised by hidden tags the app sets on them, not by name. Renaming or moving them is harmless. If they are deleted, the app makes new ones with the next upload.

## 4. How uploads behave

The app checks the internet by itself every 30 seconds, in the background. The sidebar shows it on two lines: the internet (*Internet connected*, *Working offline*, *No internet access*) and, once Drive is connected, the cloud backup (*Cloud backup connected*, *Uploading backups*, *Backups waiting to upload*, *Cloud service unavailable*, *Backup upload failed*, *Reconnect Google Drive*). **Settings → Backup → Google Drive** shows the details: internet, whether Google Drive itself answers, uploaded / waiting / failed counts, the last upload, progress, and the last problem.

| Situation | What happens |
|---|---|
| A backup finishes | It is queued for Google Drive and uploaded in the background. The POS is never held up. |
| No internet (no network, or Wi-Fi connected without internet) | Nothing is attempted. The backup waits in the queue (*Backups waiting to upload*). When the internet is back, every waiting backup uploads by itself, one after another. The queue survives restarts and power cuts. |
| Internet works but Google Drive doesn't answer | *Cloud service unavailable.* Backups stay queued, and Drive is asked again on later rounds: 30 s, then 1, 2, 4… minutes, at most an hour apart. |
| The connection drops mid-upload | The upload pauses (*Paused: no internet*) and resumes where it stopped (Google resumable upload), not from the start, as soon as the internet is back, even after a restart. |
| The backup file on this computer is missing or changed | It is not uploaded. The backup shows *Drive upload failed* with the reason. Make a new backup. |
| The same backup is uploaded twice | It is recognised by its backup ID and not uploaded again. |
| Google Drive is full | The badge shows **Drive full**. Free up space, then choose **Retry failed uploads**. Automatic retries slow to every 6 hours. |
| Access was removed or expired | The badge shows **Reconnect needed** and uploads pause. Waiting backups are kept. Choose **Connect again**. |
| The app is restoring | Uploads pause until the restore ends. |

Every upload is checked after it lands. The size and Google's SHA-256 checksum must match the local file exactly. If they don't, the bad copy is deleted from Drive and the upload is tried again. A backup is shown as **On Drive** only after this check.

Controls: **Upload now** (anything not yet on Drive), **Retry failed uploads**, **Disconnect**.

**Disconnect** removes the app's access at Google, when online, and deletes the stored sign-in from this computer. **Backups already in Google Drive are not deleted.**

## 5. Restoring from Google Drive (including on a replacement computer)

On a new or repaired computer:

1. Install the app (no database server is needed) and `.env` as usual, with the same edition and the same `GOOGLE_OAUTH_CLIENT_ID`/`SECRET`. Create the owner account.
2. *Settings → Backup & Restore → Google Drive* → **Connect Google Drive** with the **same Google account**.
3. Under **Restore** choose **From Google Drive…**, pick a backup, then **Download, check and restore…**.
4. The backup is downloaded to this computer and checked: Drive's checksum and the app's own SHA-256, the format, the edition, the tamper check and the database version. Then the normal restore runs. It makes a safety copy, restores into a scratch database, swaps it in, and rolls back on any failure.
5. Enter the **recovery password** when asked. It is the only way to open the backup on a different computer, because the Windows-protected key on the old computer is gone. **Without the recovery password the backups cannot be opened by anyone.**
6. After the restore, sign in with the owner account as it was in the backup.

## 6. Troubleshooting

| Message | Meaning and fix |
|---|---|
| *Not set up* | `GOOGLE_OAUTH_CLIENT_ID` is missing or invalid in `.env`. Do section 1, then restart. |
| Browser shows *Access blocked: app has not completed verification* or *not a test user* | Add the Google account under **Test users** on the consent screen, or publish the app (section 1, step 3). |
| *Reconnect needed* about a week after connecting | The consent screen is still in **Testing** (7-day limit). Publish it, then **Connect again**. |
| *Reconnect needed* at another time | Access was removed in the Google account (*Security → Third-party connections*), or the Google password was changed. Choose **Connect again**. |
| *Google did not grant lasting access* | Remove the app under the Google account's third-party connections, then connect again so Google issues a new lasting sign-in. |
| *Drive full* | Free space in Google Drive or buy more storage, then **Retry failed uploads**. |
| Uploads stay *pending* | The computer is offline, or the recovery password is not set. They upload automatically when both are fine. |
| Sidebar says *No internet access* although Wi-Fi is on | The Wi-Fi is connected but the internet isn't reachable, or a Wi-Fi sign-in page is waiting. Open any web page in a browser to sign in. Sales keep working either way. |
| *Cloud service unavailable* | The internet works but Google Drive isn't answering. Nothing to do: backups wait and upload when it answers again. |
| *The Google Drive backups could not be listed* | Check the internet connection and that Google Drive still shows *Connected*. |

## 7. For developers

- Code: `apps/api/src/modules/backup/cloud/` (the Drive client and upload queue) and `apps/desktop/src/main/google-oauth.ts` and `cloud-ipc.ts` (sign-in and token storage).
- The tests use a local fake of Google's token and Drive endpoints (`apps/api/src/test/fakeGoogle.ts`), selected with `GOOGLE_API_BASE_URL=http://127.0.0.1:<port>`. They cover the following. **No test talks to real Google.**
  - resumable uploads and interrupted chunks
  - quota errors
  - revoked access
  - corrupt uploads and downloads
  - duplicate prevention
  - edition isolation
  - PKCE and state checks
  - cancel and timeout
- To try with a real Google account, use a test Google account and a test database, never the client's production data.
