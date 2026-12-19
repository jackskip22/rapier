# Rapier Sync for Android

Rapier Sync is the separate network-capable companion. Rapier itself keeps its no-INTERNET boundary. The companion
owns plain Markdown files and attachments in a folder the person chooses. Provider implementations cover Dropbox,
Google Drive, OneDrive, WebDAV, S3-compatible storage and Cloudflare R2. The blockers below prevent a complete
six-provider qualification. Other apps can read the files. There is no Rapier content key,
passphrase, recovery phrase, vault format or migration path.

## Boundaries

- The signature-protected Binder service additionally checks the exact paired package, one-package UID and current
  signing certificate. Each data operation verifies Rapier Pro through the authenticated callback.
- IPC carries an opaque approved destination, an area (`notes` or `attachments`), one file name, exact bytes, a digest
  and a provider revision. It cannot carry a provider URL, credential or arbitrary network request.
- Mutating transfers require a provider-enforced condition: create only if absent, or replace/delete only the revision
  last read. Unsupported conditions refuse. Google Drive replaces and trashes with Drive v2's `If-Match` on the file's
  ETag. Google's documentation does not promise it, so setup first proves it on a disposable file: a stale media PUT and
  a stale metadata PUT must both answer 412, or the folder is refused. Unconfirmed transfers keep the local original.
- Provider OAuth/PKCE, S3 keys and WebDAV passwords are wrapped by Android Keystore in the companion's no-backup
  storage. This protects provider credentials. It does not encrypt the person's files.

## Transfer and recovery

`PlainSpool` publishes a whole upload body and its receipt together, including the destination binding and original
condition. The receipt checksum binds all metadata and the body digest. It checks the complete byte count and SHA-256
before admission. Exact duplicates are verified without a second staged body. Startup removes only abandoned,
unpublished staging and already-retired jobs. Published jobs survive interruption, sign-out and a forgotten destination.

An explicit resume reads the remote file first. If its bytes already match, the journal acknowledges the previous
unknown outcome without writing again. Otherwise it retries the original condition. A newer remote revision is
never overwritten. The queued original stays available. Successful uploads are read back completely before the
local job is acknowledged. Retirement atomically renames the directory, syncs its parent, then deletes its contents.
Restart establishes that rename's durability before cleanup. Corrupted receipts or bodies refuse rather than silently
disappearing.

Pause stops the plain stores and their network exchanges. A generation guard refuses older operations even after
resume. Before durable journal admission cancellation publishes nothing. After admission the retained job can resume.

## Setup

The existing plain-files form is the only storage screen. It probes the provider's conditional writes and requires
acknowledgement that anyone with access to the folder can read the files. Dropbox and OneDrive use native public-client
PKCE registrations. Google uses Play services AuthorizationClient with `drive.file`. It has no redirect or client secret.
Build-time `RAPIER_<SERVICE>_CLIENT_ID` and `RAPIER_<SERVICE>_REDIRECT`
values are public registration facts, never secrets. Callback state and credentials survive process death in sealed
provider custody. Production OAuth transfers use the enrolled provider folder ID. Replacing a former display path
cannot redirect retained uploads.
Google's sealed route retains interrupted enrollment. Drive's account ID and email bind silent renewal. Forget fences
transfer before revocation, including other owners in this process after a failed durable write. Forget retains the
Google account grant while another approved folder uses it. Android package and
signing-certificate registration is required before setting `RAPIER_DRIVE_ANDROID_AUTH_READY=true` (default false).

## Open blockers

- Google Android registration, installed Play services and real-account sign-in remain unqualified. Eight native-owner
  Robolectric cells pass. They use provider/credential doubles. Custom-scheme returns are removed.

- Google Drive: replacement and trash rest on the setup probe above (v2 ETag `If-Match`), proved with API doubles.
  A real account has not run it.
- Plain OAuth recovery UI: durable credential owners still retain interrupted issuance, enrollment and revocation.
  The plain form does not yet expose every pending/revoking custody after process loss or a failed Forget. Removing
  the vault-only route exposed this gap. An owner-approved recovery presentation is needed before release.

R2 currently uses its S3 API with a bucket key. Cloudflare OAuth credential custody is retained, but its removed
vault-only screen and REST object transport are not a plain-files implementation. A conditional plain Cloudflare
OAuth store and setup route remain open. Do not claim parity or live sign-in qualification for them.

## Verification

The focused JVM row is `android-sync-companion`. `android-sync-plain-files` exercises the provider adapters through
the main app's plain courier, the companion service and API doubles. Drive's current functional blocker must be
reported as incomplete, never silently converted to a passing provider case. The JVM rows do not execute Android Binder, Keystore,
WebView, the installed pair or a real service. Run Gradle through the current `handover/tools/android-toolchain.py`.
Never run an emulator. SDK license acceptance follows the owner's recorded 23 October 06:25 authorization. A source or fixture update is not proof that
its checks ran.
