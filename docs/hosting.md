# Host a Plotema workspace

Use this mode to reach one persistent workspace from a browser. The desktop app runs independently and keeps its own database. Use a `.plotema` bundle to move a project with its media between instances. Plain JSON contains only the project and media references. Project permissions, review threads and revision history stay in the original workspace.

## Choose who can see each project

| Setup | Project visibility |
| --- | --- |
| Managed accounts, with at least one `admin` | Choose this when projects have different audiences. New projects are private to the creator and administrators until shared. |
| Workspace-wide accounts, with only `editor` and `reviewer` roles | Everyone can read all active projects. Editors can also edit, export, archive, restore and manage reviews for all projects. |
| Shared password | Everyone has full editing access. Review names are supplied by the user and carry no verified account ID. |

**Starting with an admin permanently enables managed access for that database.** If the workspace already contains projects, read [Enable project access on an existing workspace](#enable-project-access-on-an-existing-workspace) before starting it with an admin.

### Managed project roles

The account file sets the maximum permissions for each person. A workspace administrator has owner access to every project. An editor can create projects and hold different roles on other projects. A reviewer can only receive reviewer access. Signing in alone gives an editor or reviewer no access to anyone else's projects.

| Project role | Permissions |
| --- | --- |
| Owner | All editor permissions, plus sharing, transferring ownership, archiving and reopening archived projects. |
| Editor | Change and export the project, work with media, read and restore history, and manage comment priority, assignments, anchors and resolution. |
| Reviewer | Read the latest saved project and discussions, start threads and reply. This role has no script editing, revision history, export or thread management permissions. |

Access to a project includes its notes, world data and review discussions. Reviewers can copy what they read. Comments can retain quoted text from earlier drafts. Project owners can see the names, usernames and account roles of everyone in the workspace when they invite people. Use separate workspaces if even the account directories must remain separate.

## Run locally

From the repository root, install Rust with Cargo, a C compiler for bundled SQLite, tar and Node.js 24.7+ or 26 with npm. Build the UI, the Rust server and the local backup tool.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run build
node scripts/rust.mjs build --locked --release -p plotema-server -p plotema-core --bin plotema-server --bin plotema-backup --bin plotema-script
```

### Large script transfer

For a new script in a hosted workspace, choose **Paged script** in **New project**. For an existing project, use **Duplicate** in **Projects** and select the destination format. These commands also work after a workspace has been enrolled for managed access. A copy belongs to the user who creates it. Media stays in the same workspace and the original retains its member list, reviews and history. Only owners can archive and reopen an archived project in a managed workspace.

In the browser, use **Projects → Import → Import paged script · .jsonl**. This works with a shared password or an editor or administrator account, including after enrollment. Each confirmed import starts an independent history at revision 1. Its owner in a managed workspace is the importing account. Original project permissions, reviews and version history stay behind. The file includes private notes. Only share it with trusted recipients. With ordinary JSONL, missing and inaccessible media both prevent import.

To move a script with its files, choose **Export · .jsonl → Include media files**. This includes the whole asset library of that revision, including unused files. The browser shows the number and combined size of distinct files. The limits are 6 MiB per file and 128 MiB in total before base64 encoding. The server verifies each file during preview. On confirmation, the files and project are stored together. In a managed workspace, the importing account receives the same access to the included files as for a direct upload.

The server accepts up to 1 GiB + 64 KiB of JSONL including the header, encoded files and line endings. The [project and scene limits](../crates/core/README.md#paged-scripts) still apply. Allow disk space for two anonymous temporary files of this size in addition to the database and its journal. The server allows one transfer per session and two per process. Each expires after 10 minutes idle or an hour in total. Sign-out, cancellation and server restart discard pending uploads. File transfer and initial validation run outside the database write transaction. Confirming a large import can delay other writers.

Use [plotema-script](../crates/core/README.md#paged-scripts) on the database host for paged JSONL transfers. The Docker image also includes this command. For example, with an unmanaged workspace and the local script mounted at `/input/draft.jsonl`, run `plotema-script import /input/draft.jsonl --database /data/plotema.sqlite3` as the service account. A transfer creates a new project and holds a write transaction through validation. Schedule large transfers outside editing sessions.

If you need to preserve the project ID on a managed installation, use the transfer command before enrolling the workspace. Use the administrator's Projects screen to assign ownership and grant editor or reviewer access after enrollment. The transfer command refuses a managed database. Active editors can edit scenes, choices and character profiles in the browser. Profile access includes private writing notes and file references. Grant reviewer access to people who only need the script and its discussions. Reviewers can browse active paged scripts, post comments and reply. Use workspace backups for complete migrations.

When access changes during a paged edit, the browser offers **Download draft** for unsaved changes. This JSON file records the project, base revision and changed fields or paragraphs. A new speaker draft can include the scene changes and the character fields together. File contents stay in the workspace. Structural edits include ordering and removed IDs. Use it to recover the work manually after checking the latest version. The file cannot be imported as a project. Unsent comments and replies can be downloaded separately as text.

### Sign-in setup

Each password must be at least 16 characters and at most 512 UTF-8 bytes. Use unique passwords from a password manager. The `hash-password` command prompts twice without echoing the password and returns an [Argon2id verifier](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#argon2id). Choose **one** of the following setups.

### Named accounts

Set `PLOTEMA_ACCOUNTS` to a private UTF-8 JSON file without a byte order mark. The server reads it once at startup. The file must contain a nonempty array. Each object has four required properties.

| Property | Rules |
| --- | --- |
| `username` | 1–64 ASCII letters, digits, periods, underscores or hyphens. Sign-in ignores letter case. Names must be unique regardless of case. |
| `displayName` | A nonempty single line of up to 128 UTF-8 bytes without control characters or leading or trailing whitespace. |
| `role` | Exactly `admin`, `editor` or `reviewer`. Including an administrator enables managed project access. |
| `passwordHash` | The complete output line from `plotema-server hash-password` for this person. |

The examples create a new **managed** workspace. Replace the sample names with your own. For workspace-wide access on an unmanaged database, omit the administrator from the account file. On a POSIX host, use a fresh shell. Enter the administrator password first, then the editor password, then the reviewer password.

```sh
(
  set -euC
  umask 077
  mkdir -p "$HOME/.plotema"
  admin=$(target/release/plotema-server hash-password)
  editor=$(target/release/plotema-server hash-password)
  reviewer=$(target/release/plotema-server hash-password)
  cat > "$HOME/.plotema/accounts.json" <<EOF
[
  {"username":"kit","displayName":"Kit","role":"admin","passwordHash":"$admin"},
  {"username":"alex","displayName":"Alex","role":"editor","passwordHash":"$editor"},
  {"username":"sam","displayName":"Sam","role":"reviewer","passwordHash":"$reviewer"}
]
EOF
)
```

In PowerShell 7, use a private directory accessible only to the service account.

```powershell
$directory = Join-Path $HOME '.plotema'
New-Item -ItemType Directory -Force $directory | Out-Null
$file = Join-Path $directory 'accounts.json'
if (Test-Path -LiteralPath $file) { throw "Accounts file already exists" }
$admin = .\target\release\plotema-server.exe hash-password
if ($LASTEXITCODE -ne 0) { throw "Administrator password setup failed" }
$editor = .\target\release\plotema-server.exe hash-password
if ($LASTEXITCODE -ne 0) { throw "Editor password setup failed" }
$reviewer = .\target\release\plotema-server.exe hash-password
if ($LASTEXITCODE -ne 0) { throw "Reviewer password setup failed" }
@(
  @{username='kit'; displayName='Kit'; role='admin'; passwordHash=$admin}
  @{username='alex'; displayName='Alex'; role='editor'; passwordHash=$editor}
  @{username='sam'; displayName='Sam'; role='reviewer'; passwordHash=$reviewer}
) | ConvertTo-Json -AsArray | Set-Content -LiteralPath $file -Encoding utf8NoBOM
Remove-Variable admin, editor, reviewer
```

Start the server with both shared password options unset, including any inherited values. Use the following commands in a POSIX shell.

```sh
unset PLOTEMA_PASSWORD PLOTEMA_PASSWORD_HASH_FILE
export PLOTEMA_ACCOUNTS="$HOME/.plotema/accounts.json"
target/release/plotema-server
```

For PowerShell, use the equivalent commands below.

```powershell
$env:PLOTEMA_PASSWORD = $null
$env:PLOTEMA_PASSWORD_HASH_FILE = $null
$env:PLOTEMA_ACCOUNTS = Join-Path $HOME '.plotema\accounts.json'
.\target\release\plotema-server.exe
```

#### Share a project

1. Visit [http://127.0.0.1:8787](http://127.0.0.1:8787). Sign in as the editor and create a sample project. In a separate browser profile, sign in as the reviewer and verify that the project is private.
2. As the editor who created the project, open **Project access**. Find the reviewer by name or username and select **Add**. New members start as reviewers. Change the role to **Editor** for an eligible colleague who needs to write. Select **Save changes**.
3. As the reviewer, refresh **Projects**, open the shared project and start a discussion. Check the author from the editor profile. To withdraw access, remove the person in **Project access** and save.

To hand a project over, add the new owner if needed, open their role menu and select **Transfer ownership**. Confirm the transfer, review the resulting list and select **Save changes**. The previous owner normally remains an editor. Administrators retain owner access across the workspace.

The server checks current permissions for every command. Withdrawing access prevents subsequent reads and writes. It cannot recall copies already loaded into a browser or saved elsewhere. If two people change permissions concurrently, the second save returns a conflict. Select **Reload access**, check the latest list and reapply the intended changes. Concurrent script edits have a separate revision check. Preserve a local copy of any unsaved writing before reloading a conflicting draft.

Archives are visible only to owners and administrators. Reopening an archived project restores access for its existing members. Media access covers files used by any saved revision of a project the person owns or can edit, including older drafts. An editor or administrator can also access files they previously uploaded under that username. A workspace reviewer cannot download media.

#### Enable project access on an existing workspace

1. Stop the service and [back up](#backup-and-recovery) the database and current credentials. Test migration on a private copy first. Use a compatible server version for every process that could access this file.
2. Add an administrator to the private named accounts file. If switching from a shared password, create accounts for everyone who needs access and unset both shared password options. Keep the original `PLOTEMA_DB` path.
3. Start the server. The first run records managed mode and indexes media references across saved revisions. This can take time on large workspaces. Existing projects have no assigned owner, so **only administrators can access them** until an administrator shares them or assigns ownership.
4. Sign in as an administrator. Review each project's membership and transfer ownership as needed. Check an editor and a reviewer account in separate browser profiles before reopening the service.

The server refuses to start a managed database without at least one configured administrator. If the last administrator loses access, create a fresh verifier, update the protected accounts file and restart. Keep the managed database intact. Avoid downgrading to a server version that predates project authorization.

#### Maintain accounts

To add or remove a person, change a workspace role or rotate a password, update the private file and restart the service. A restart revokes all sessions. Preserve each person's exact configured username, including capitalization. The server uses it for project membership, upload records and review attribution. A display name can change without altering these links.

Transfer ownership and remove grants when someone leaves. Removing a login preserves past comments and stored grants. **Never reuse a retired username** because a replacement account could inherit access. Changing an editor to a workspace reviewer caps existing grants at reviewer access. Review those grants before restoring editor privileges.

### One shared password

Leave `PLOTEMA_ACCOUNTS` and `PLOTEMA_PASSWORD` unset. On first setup with a POSIX shell, run the following.

```sh
umask 077
mkdir -p data
target/release/plotema-server hash-password > data/workspace.phc.new &&
  mv data/workspace.phc.new data/workspace.phc
export PLOTEMA_PASSWORD_HASH_FILE="$PWD/data/workspace.phc"
target/release/plotema-server
```

In PowerShell 7 from your own private directory, use the following commands.

```powershell
New-Item -ItemType Directory -Force data | Out-Null
$hash = .\target\release\plotema-server.exe hash-password
if ($LASTEXITCODE -ne 0) { throw "Password setup failed" }
$env:PLOTEMA_PASSWORD_HASH_FILE = Join-Path $PWD 'data\workspace.phc'
Set-Content -LiteralPath $env:PLOTEMA_PASSWORD_HASH_FILE -Value $hash -Encoding utf8NoBOM
.\target\release\plotema-server.exe
```

Visit [http://127.0.0.1:8787](http://127.0.0.1:8787) and sign in with the password you entered. Use the exact host shown at startup. The address `localhost` is a distinct host. To rotate the password, run the hash step again and restart the process. A restart revokes all active sessions.

## Shared paragraph drafts

Named editors may join a temporary writing session for a single saved paragraph. Everyone joining that paragraph at the same project revision can see the participants and shared wording. Joining starts with a server lookup of the saved text. Each `writeTogether` request verifies the session and current editor access. A membership change invalidates previous rooms for that project. Reviewers and shared-password sessions cannot join.

The server keeps the shared text in memory. It never writes the session to project history, backups or the activity feed. A session allows up to 64 KiB of UTF-8 text. A server can hold 128 simultaneous paragraph drafts, with up to eight open tabs per login. Closing the last participating tab through the editor releases the draft. An abandoned tab loses access to the draft after two minutes of inactivity. The server removes idle entries on access and checks for abandoned drafts every ten seconds. Restarting the server ends all sessions.

A shared draft has its own version. A stale offer returns the current wording for comparison. For the last 32 edits the server also keeps the positions and lengths of the changes in memory. When a participant misses multiple versions, the response can identify separate changed ranges in the previous and current text. These hints exclude changes before the tab joined. They carry no old wording. Outside that window, the editor compares the two full copies. Accepted offer numbers allow a writer to retry after losing a response. Cursor sharing requires a separate opt-in from both participants. Cursors refer to one draft version, use UTF-16 offsets and expire after six seconds. To retain a draft in history, an editor must apply the text to the script and save it under the usual permissions, revision and reservation checks.

## Scene activity

[Follow saved changes](../README.md#following-saved-scene-changes) is available in **Edit scene** for named editors. It starts off. A visible editor calls `scriptSceneChanges` with the project ID, revision, scene ID and position. It waits 1.6 seconds after a response or five seconds after a failure. A hidden tab, a pending save or a comparison awaiting a decision pauses checks. The server verifies read access on every request, including checks where the revision has not changed. Following creates no presence record. It does not transmit selections, draft text or undo history.

Only editors with named accounts can see or share scene selections. In managed workspaces, the project must be active and the current account must have owner or editor access. The server rechecks this on each request. Changing project membership invalidates earlier announcements for that project. Reviewers and shared-password sessions cannot use scene activity.

With scene sharing off, the browser requests activity every eight seconds while the project is visible, or every four seconds while the panel is open. Sharing a scene shortens that interval to three seconds. The browser checks every 1.2 seconds with another writer in the scene and every 180 ms while receiving cursor movements. After two seconds without movement, a stationary cursor is checked every 750 ms. It coalesces selection movements into at most one additional update every 180 ms and waits for the last response before sending the next position. Reading activity shares no selection. Opting in adds a tab identifier, increasing sequence number and selected scene ID. Other editors receive the username, display name and scene ID. When an account shares from several windows, its most recent active selection appears once. People using the same account do not appear to each other.

Cursor sharing is a separate opt-in. Only editors sharing the same scene can receive a cursor. The server accepts a saved revision number, a paragraph ID and an optional UTF-16 offset. It discards positions from other revisions. The browser omits the offset for changed text and suppresses positions in new paragraphs. Cursor updates expire after six seconds without a refresh. No cursor data is persisted in the script, history or backups.

Announcements are in memory. The server drops them on logout, restart or session removal and ignores any that have gone 26 seconds without an update. Each session can hold up to 12 active or recently closed tab entries. A hidden tab requests removal and pauses updates. If the request cannot reach the server, expiry handles the departure. Activity neither changes project history nor reserves editing rights.

The [incoming changes panel](../README.md#checking-project-activity) reads saved revisions on demand. Its save list uses the same 50-entry metadata pages as the reference browser. Opening or loading a comparison creates no revision.

## Serve a remote browser over HTTPS

1. Choose a dedicated hostname and configure DNS and TLS at your reverse proxy. Keep the upstream process and database on a trusted host. Expose only the proxy's HTTPS endpoint to users. For a private studio, restrict access to your VPN or put an identity-aware gateway in front.
2. Set `PLOTEMA_ORIGIN=https://scripts.example.org` with your own hostname. Keep `PLOTEMA_BIND=127.0.0.1:8787` with a native server and a proxy on the same host. Provide the private credentials file and the source archive.
3. Proxy the entire origin, preserving `Host` and `Origin`, including any nonstandard port. Pass cookies and request bodies through. Allow 16 MiB for `/api/call`, 33 MiB for `/api/test-import` and 4 MiB for `/api/script-import`. Preserve the `Plotema-*` request headers. Set upstream connection and body timeouts, limit login traffic and exclude cookies, request bodies and credentials from logs. A minimal [Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) configuration is shown below.

```caddyfile
scripts.example.org {
    reverse_proxy 127.0.0.1:8787
}
```

4. Open your HTTPS URL in a fresh browser session. Confirm you see a sign-in prompt, sign in, save a test project, reload and verify its title and text. Sign out, reload and verify access requires signing in again. Check the source download from the same hostname.

The Rust listener speaks HTTP. Configuring an HTTPS origin enables secure cookies and origin checks. Your proxy terminates TLS. Keep the listener inaccessible from untrusted networks even when testing on a LAN.

## Run with Docker

Build from a clean, reviewed source tree. The image compiles the browser and server separately, runs as UID/GID 10001, and bundles its source at `/source`. The [named volumes](https://docs.docker.com/engine/storage/volumes/) below persist independently of the container. The following example uses one shared password.

```sh
docker build -t plotema-server .
docker volume create plotema-auth
docker volume create plotema-data

docker run --rm -it --entrypoint sh \
  --mount type=volume,src=plotema-auth,dst=/auth \
  plotema-server -c 'umask 077 && plotema-server hash-password > /auth/new && mv /auth/new /auth/workspace.phc'

docker run -d --name plotema --restart unless-stopped \
  --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  -p 127.0.0.1:8787:8787 \
  --mount type=volume,src=plotema-auth,dst=/auth,readonly \
  --mount type=volume,src=plotema-data,dst=/data \
  -e PLOTEMA_ORIGIN=https://scripts.example.org \
  plotema-server
```

Use the HTTPS proxy above and substitute your real hostname in both places. The container listens on its private interfaces. The published host port stays on loopback. Keep untrusted containers off the same network. To rotate the verifier, rerun the interactive hash command and restart the service. Back up the data before upgrading.

For **named accounts**, build the image and create the data volume as above. Prepare the accounts file separately, granting UID 10001 read access to that file. Keep the directory private. The image uses `/auth/workspace.phc` only when all three credential options are unset. Set just `PLOTEMA_ACCOUNTS` for named accounts. The server rejects conflicting options.

```sh
docker run -d --name plotema --restart unless-stopped \
  --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  -p 127.0.0.1:8787:8787 \
  --mount type=bind,src="$HOME/.plotema/accounts.json",dst=/auth/accounts.json,readonly \
  --mount type=volume,src=plotema-data,dst=/data \
  -e PLOTEMA_ACCOUNTS=/auth/accounts.json \
  -e PLOTEMA_ORIGIN=https://scripts.example.org \
  plotema-server
```

Recreate the container with the same data volume after replacing a bind-mounted accounts file. Verify that sign-in uses the updated accounts.

### Test an installation before using real projects

Run these checks from the checkout that built the server. They need Node.js with `crypto.argon2Sync`, OpenSSL and tar. Each command creates a temporary HTTPS proxy on loopback and its own credentials, project and storage. The image check requires a local Linux Docker engine and creates disposable volumes. Neither command connects to an existing workspace.

```sh
# After building the Docker image
node tests/hosting.mjs --image plotema-server

# After the native build in Run locally
npm run source
node tests/hosting.mjs --bin target/release
```

For an extracted native server bundle, pass its directory twice, as the binary directory and the directory containing `dist` and `source.tar.gz`. The check compares the public source archive byte for byte with the checkout, including line endings.

The test grants and revokes project access, saves a scene, backs up the running service, makes a later edit and rotates a password. It opens the backup in separate storage and checks that both versions still have the expected text, discussions and membership. Repeat your own restore drill with the actual proxy and deployment settings before an upgrade.

## Configuration

| Environment variable | Native default | Purpose |
| --- | --- | --- |
| `PLOTEMA_BIND` | `127.0.0.1:8787` | Numeric IP address and port. A non-loopback bind requires an HTTPS origin. |
| `PLOTEMA_ORIGIN` | HTTP loopback address derived from bind | Exact external origin. Use a single host without a path. |
| `PLOTEMA_DB` | `data/plotema.sqlite3` | SQLite file on local disk. Parent directories are created as needed. |
| `PLOTEMA_DIST` | `dist` | Public Vite build directory containing `index.html`. |
| `PLOTEMA_ACCOUNTS` | unset | Path to the private named accounts file. Mutually exclusive with both shared password options. Any `admin` account enables managed access for the database. |
| `PLOTEMA_PASSWORD_HASH_FILE` | unset | Path to the private verifier file. |
| `PLOTEMA_PASSWORD` | unset | Test-only alternative to the hash file. A plaintext environment variable can appear in process and container inspection. Set exactly one credential option. |
| `PLOTEMA_SOURCE` | unset | Public source archive. An explicitly configured missing file prevents startup. |

Paths are relative to the process working directory. Protect the database and credentials with service-account permissions. Keep them outside the public directory and build inputs. Serve only trusted build output, without symlinks to external files. Projects, reviews and history are stored unencrypted on disk. Use encrypted storage and encrypted backups for confidential scripts.

## Sessions and operational limits

- The server allows ten sign-in attempts per rolling minute across the entire workspace and at most two concurrent password verifications. These limits are shared across usernames and clients, so apply per-client limits at your gateway as well. Unknown usernames and incorrect passwords receive the same [generic sign-in error](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html#authentication-and-error-messages).
- Each sign-in creates a random 256-bit token in an HttpOnly, SameSite=Strict cookie. HTTPS adds Secure and the `__Host-` prefix. Up to 128 sessions stay in process memory for at most 12 hours. Signing out revokes the current token. See [OWASP session guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) and [cookie prefix semantics](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie).
- Every POST must carry the configured [origin](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html#using-standard-headers-to-verify-origin). The server compares the request host against the configured hostname and ignores forwarded host headers. A `403` can indicate the wrong URL, a proxy configuration error or a restricted command. Use the same origin for the UI and API.
- During an edit confined to existing scenes, autosave sends only the changed scenes and the base revision. The server validates the complete project in one transaction, keeps full revision snapshots and returns a small receipt. Adding, removing or reordering scenes and editing project fields uses a full save. An interrupted client should verify the current revision before resubmitting changes.
- To measure contention, set `PLOTEMA_QUEUE_METRICS=1` before startup and capture standard error. The default is off. Each completed admission attempt for an authenticated project request emits a JSON line with `event` set to `plotema.queue`, `depth` (waiting requests including this one at entry), `waitUs` (microseconds spent at admission) and `outcome` (`immediate`, `admitted`, `full` or `timeout`). A full queue reports its capacity. These samples exclude request bodies, commands, session IDs and user names. Compare them with client timings to distinguish admission delays from subsequent work such as waiting for the workspace lock. Cancelled requests may have no sample. A separate thread drains up to 1,024 pending samples. Excess samples are dropped if the log sink falls behind.
- Login accepts up to 8 KiB of JSON. Ordinary project requests accept up to 16 MiB to accommodate JSON escaping. The full editor accepts up to 8 MiB of compact JSON. [Paged scripts](../README.md#working-with-a-paged-script) support up to 1 GiB through scene-level operations. Run one server process per workspace. SQLite writes are serialized. For file-backed workspaces using WAL, the server uses a separate read-only connection for the project list, script pages, scenes, saved scene changes, cast and character profiles. Each request checks membership and reads content from the same committed snapshot. During a large copy these readers can continue to see the original project. Other commands can wait until the copy finishes. Eight project requests can be active at once. Up to 24 more can wait for at most two seconds before the server parses their JSON. A full queue or expired wait returns HTTP 503 with `Plotema-Admission: rejected` and `Retry-After: 1`. These headers indicate that the server did not dispatch the command. The browser retries `saveParagraph`, `saveScriptScene`, `placeScriptScene`, `saveScriptChoice` and `saveScriptCharacter` once after at least a second, using the original body. Do not add these headers at a proxy. On a connection failure or an unmarked 503, check the saved revision before trying again. A revision conflict returns HTTP 409 and requires checking the latest project. Sessions are checked again after admission and before store access.
- `POST /api/test-import` accepts only `storyTestImportPreview` and `storyTestImport`. It uses the same session, account, origin, project permissions and command envelope as `/api/call`. The 33 MiB request allowance covers a 16 MiB [test suite](../crates/core/README.md#story-tests) sent as an escaped JSON string with its selection and project reference.

- `POST /api/script-import` accepts `application/octet-stream` through the same session and origin checks. Use a fresh UUID in `Plotema-Import` throughout the transfer and the signed-in username in `Plotema-User` for named accounts. Send each `Plotema-Action: chunk` with its zero-based byte offset in `Plotema-Offset`, the total file size in `Plotema-Size` and 1 byte to 4 MiB of raw file data. Continue at the returned `offset`. Other actions have empty bodies. After the last byte, `preview` validates the file and returns the future project ID and counts. Use `cancel` to discard the transfer or `apply` to commit the reviewed copy. After a lost reply use `receipt` with the same transfer UUID and session. A matching copy ID confirms the write. Check current access in `list` before opening it. A null receipt leaves the result uncertain. Each session remembers up to 16 completed or cancelled transfers for ten minutes, in memory only. A new upload creates another copy.

### Browser API

Saved character views are workspace data. Editors can list their own views and shared ones with `castViewList` and a project `id`. A `castViewSave` request includes `id`, `viewId`, `name`, `settings`, `shared` and `version`. Use a new ID and version zero when creating a view. Send the returned version for an update or a `castViewDelete` request with both IDs. Only the creator can update or delete a view. Reviewers cannot use these commands. A shared login has a single personal library. See [saving a casting or recording view](../README.md#saving-a-casting-or-recording-view) for the visible settings.

All API responses use `Cache-Control: no-store`. Use JSON for POST bodies. The browser handles the session cookie.

| Request | Shared password | Named accounts |
| --- | --- | --- |
| `GET /api/session` | Returns `authenticated` and `sourceAvailable` | Also returns `named: true`, `managed: true` for managed databases, and, when signed in, `user` with `username`, `displayName` and `role` |
| `POST /api/login` | `{"password":"…"}` | `{"username":"sam","password":"…"}` |
| `POST /api/call` | `{"action":"list","payload":{}}` | `{"username":"sam","action":"list","payload":{}}` |
| `POST /api/logout` | `{}` | `{"username":"sam"}` |

Login and logout return the updated session state. In named mode, retain the exact `user.username` returned to this tab. The server requires it on each command and sign-out, alongside the session cookie. If a separate tab has switched accounts, the server returns `401` and preserves the new session. Reload the tab to confirm the active account before continuing.

The server [checks authorization on each command](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html#validate-the-permissions-on-every-request). For workspace-wide named accounts, reviewers can use only `list` with `{}` or `{"archived":false}`, `get` with `{"id":"…"}`, `scriptPage` and `scriptScene` for active paged projects, `reviewList`, `reviewCreate` and `reviewReply`. In both named modes the server derives the author and author ID from the session when creating, replying to or updating a thread. In shared mode it discards any submitted account ID.

#### Managed project commands

The server uses the authenticated account and stored membership to [authorize access to each project](https://cheatsheetseries.owasp.org/cheatsheets/Insecure_Direct_Object_Reference_Prevention_Cheat_Sheet.html). The effective role for a particular project is `owner`, `editor` or `reviewer`. Read it from the response each time. A workspace editor can be a reviewer on a particular project.

| Action | Payload and result |
| --- | --- |
| `list` | Send `{}` for active projects. Each visible summary includes `access`. Use `{"archived":true}` for archives available to the owner or administrator. |
| `openProject` | Send `{"id":"…"}` to receive the latest active `project` and its current `access` together. |
| `reviewList` | Returns `access` alongside the review version and project revision. |
| `projectAccess` | Owners and administrators send `{"id":"…"}` to receive `version`, `owner`, `members` and the public account directory `accounts`. |
| `updateProjectAccess` | Owners and administrators send `id`, the current access `version`, the exact `owner` username and the complete `members` list. Each member has `username` and `access` of `editor` or `reviewer`. Only administrators can leave `owner` null. The response is the updated access record. |

Keep the owner and administrators out of the members list. An access update replaces the full list and uses its own version counter. On HTTP 409, fetch the current record before reconciling changes. On HTTP 403, refresh the project list to check current access.

## Backup and recovery

Run `plotema-backup` on the database host as the service account. It uses direct filesystem access. No browser endpoint, login or project grant is involved. **Anyone with the archive can read the entire workspace.** It contains active and archived projects, revisions, media, private drafts, comments, recording takes and project grants. Unsaved edits in a browser are outside the snapshot.

The archive is unencrypted. Keep it on protected encrypted storage outside the web root, build inputs and public source archive. Save the current `PLOTEMA_ACCOUNTS` or `PLOTEMA_PASSWORD_HASH_FILE` separately along with deployment settings and the matching Plotema release. They are external to the database. Keep backup reports private too.

**Before upgrading**, create and verify a backup with your installed release. Keep that release with the backup. Large projects can start sharing scene data across revisions on their next save. Existing revisions stay in place, and no manual conversion is required. Older releases cannot read these new revisions. Upgrade the application and backup utility together. To roll back, restore the pre-upgrade backup into a new directory. Changes made after that backup will be absent from the restored copy.

For a trial upgrade, verify the original backup with the new tool and restore it to a new database path. The current tool recognizes older layouts from before imported story tests and scene discussions. Opening the restored database in Plotema creates the missing tables and indexes. If verification fails, keep the original file and check it with its matching release before proceeding.

### Create and verify a snapshot

The tool uses the [SQLite online backup API](https://sqlite.org/backup.html) to read a consistent snapshot while the server is running. It includes committed changes in the [write-ahead log](https://sqlite.org/wal.html). Keep the original database and its sidecars together. Copying just the live SQLite file can lose saved changes. The service account may need to write SQLite sidecars in the database directory.

Use the tool from the same release as the server. It checks the current database schema. Before upgrading an older installation without this tool, stop its server cleanly and preserve its entire data directory. Test the upgrade on a copy.

On a POSIX host, adapt this script to the actual paths. The destination directory must already exist before calling the tool. Allow space there for roughly twice the database size plus overhead during creation. Verification uses a private directory under the system temporary directory for another full database image. Use a protected local disk for that space.

```sh
#!/bin/sh
set -euC
umask 077
tool=/opt/plotema/target/release/plotema-backup
db=/srv/plotema/data/plotema.sqlite3
dir=/mnt/private-backups/plotema
mkdir -p "$dir"
file="$dir/workspace-$(date -u +%Y%m%dT%H%M%SZ).plotema-backup"
report=$("$tool" create --database "$db" --output "$file")
printf '%s\n' "$report" > "$file.json"
checked=$("$tool" verify "$file")
test "$checked" = "$report"
```

Each successful command prints a single JSON report with `createdAt` in Unix milliseconds, archive `bytes`, counts for active `projects`, `archived` projects, `revisions`, `media`, review `threads` and `recordings`, plus `managed` and `sha256`. Exit codes are 0 for success, 1 for an operation failure and 2 for incorrect arguments. A busy workspace can be retried later. If reporting fails, check whether a file was created before retrying.

Store the creation report independently where only authorized operators can change it. The `sha256` value covers the format header, timestamp, payload length and SQLite image. A whole-file hash will differ. Verification checks the archive, schema, SQLite integrity, foreign keys and project heads. It also checks historical project IDs and revision numbers, manifest checksums and the content hashes of referenced scene data. Budget time for reading the history of large workspaces. A checksum alone cannot authenticate a file. Verification does not validate every historical story rule or recording. Only process backups from a trusted source.

For example, install the script privately as `/opt/plotema/nightly-backup` and schedule `15 2 * * * /opt/plotema/nightly-backup` in the service account's crontab. On Windows, use Task Scheduler with the equivalent commands and a unique filename each run. Prevent overlapping runs, alert on failures and missing backups, and check the age of the last verified copy. The CLI never prunes files. An example retention policy keeps 14 daily and 8 weekly verified copies, expiring older copies only after a newer backup passes. Adjust the schedule to the amount of work you can afford to lose. [Keep a separate offline copy and rehearse recovery regularly](https://www.cyber.gov.au/sites/default/files/2023-03/ACSC_Small_Business_Guide_A4_First_Nations_0.pdf#page=11).

### Restore without overwriting a workspace

Choose a fresh private directory and obtain the expected digest from the independently protected creation report. Set `ARCHIVE` to the chosen archive path and `EXPECTED_SHA256` to those 64 hexadecimal digits.

```sh
set -eu
umask 077
tool=/opt/plotema/target/release/plotema-backup
recovery=$(mktemp -d /srv/plotema/recovery-XXXXXXXX)
"$tool" verify "$ARCHIVE"
"$tool" restore "$ARCHIVE" --database "$recovery/plotema.sqlite3" \
  --expect-sha256 "$EXPECTED_SHA256"
```

The optional digest check pins the exact copy through restore. Both creation and restore refuse an existing destination or a matching `-wal`, `-shm` or `-journal` sidecar. Choose a new path on conflict. Never remove sidecars to make a name available. Restore needs space for a full database on the destination disk. It neither changes the live server configuration nor merges changes saved after the snapshot.

1. Start a test instance on a different loopback port with `PLOTEMA_DB` pointing to the restored file. Keep it off the public proxy. Use the same authentication mode and current credentials. A managed database still requires `PLOTEMA_ACCOUNTS` with at least one administrator. Unset both shared-password options. Preserve exact usernames and never assign a former user's name to someone else.
2. Before letting other users sign in, compare restored project memberships and roles against current access decisions. Revoke stale grants. Check an editor and reviewer in separate sessions, an archived project, an older revision, comments and sample media.
3. Stop the test instance. When ready to switch, pause editing, stop the live server and preserve its entire previous data directory. Point the service at the verified recovered database and restart. Keep the old workspace available for rollback and account for any newer work separately.

### Docker volumes

The image includes the same CLI. These one-off containers use the existing `plotema-data` volume, a private `plotema-backups` volume and no credentials. Keep the backup volume separate from the server container. Ensure the volumes are writable by UID 10001 and reserve space for verification under `/backups`.

```sh
docker volume create plotema-backups
file="/backups/workspace-$(date -u +%Y%m%dT%H%M%SZ).plotema-backup"
docker run --rm --network none --read-only --cap-drop=ALL --entrypoint plotema-backup \
  --mount type=volume,src=plotema-data,dst=/data \
  --mount type=volume,src=plotema-backups,dst=/backups \
  plotema-server create --database /data/plotema.sqlite3 --output "$file"
docker run --rm --network none --read-only --cap-drop=ALL --entrypoint plotema-backup \
  --mount type=volume,src=plotema-backups,dst=/backups -e TMPDIR=/backups \
  plotema-server verify "$file"
```

Copy verified backups to protected storage off the Docker host. To restore, set `file` to the archive path inside the backup volume, set `EXPECTED_SHA256` as above and use a fresh [Docker volume](https://docs.docker.com/engine/storage/volumes/).

```sh
recovered=$(docker volume create)
docker run --rm --network none --read-only --cap-drop=ALL --entrypoint plotema-backup \
  --mount type=volume,src=plotema-backups,dst=/backups,readonly \
  --mount type=volume,src="$recovered",dst=/data \
  plotema-server restore "$file" --database /data/plotema.sqlite3 --expect-sha256 "$EXPECTED_SHA256"
```

Use `$recovered` in place of `plotema-data` for the isolated recovery test and eventual switch. Keep the original volume intact.

## Offer the corresponding source

[AGPL-3.0 section 13](https://spdx.org/licenses/AGPL-3.0-only.html) covers remote access to modified versions. Give remote users a prominent free download of the source that corresponds to the running build, including build scripts and modifications. Preserve the license and third-party notices.

The [Docker build context](https://docs.docker.com/build/concepts/context/#negating-matches) and native archive use the same list of individual public files in `.dockerignore`. Review the list whenever you add build inputs. If a local change adds new source files, add their exact paths before packaging. Use a clean, reviewed checkout. The Docker image sets the archive path automatically.

For a native server run `npm run source` with Node.js 24.2+ or 26 and tar on the path. Review the listing with `tar -tzf target/source.tar.gz` and check that the extracted sources rebuild your version. Place the archive in a dedicated read-only location outside the application data directory. Set `PLOTEMA_SOURCE` to that file and restart the server. The server serves the configured file without authentication at `/source`. Files in the working directory are never automatically selected for this endpoint.
