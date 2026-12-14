# Host a Plotema workspace

Use this mode to reach one persistent workspace from a browser. The desktop app runs independently and keeps its own database. Use a `.plotema` bundle to move a project with its media between instances. Plain JSON contains only the project and media references. On the server, anyone with the workspace password can read, edit, export, archive and restore every project. There are no individual accounts, roles or author audit logs. If two people save from the same revision, the second save returns a conflict. Save a copy before reloading if you want to keep those edits.

## Run locally

From the repository root, install Rust with Cargo, a C compiler for bundled SQLite and Node.js 24.2+ or 26 with npm. Build both the UI and the Rust server.

```sh
npm ci
npm run build
cargo build --locked --release -p plotema-server
```

Pick a unique password from a password manager, at least 16 characters and at most 512 UTF-8 bytes. The following commands prompt twice without echoing the password, then save an Argon2id verifier. On first setup with a POSIX shell, run the following.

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

## Serve a remote browser over HTTPS

1. Choose a dedicated hostname and configure DNS and TLS at your reverse proxy. Keep the upstream process and database on a trusted host. Expose only the proxy's HTTPS endpoint to users. For a private studio, restrict access to your VPN or put an identity-aware gateway in front.
2. Set `PLOTEMA_ORIGIN=https://scripts.example.org` with your own hostname. Keep `PLOTEMA_BIND=127.0.0.1:8787` with a native server and a proxy on the same host. Provide the verifier file and source archive described below.
3. Proxy the entire origin, preserving `Host` and `Origin`, including any nonstandard port. Pass cookies and request bodies through. Allow at least 16 MiB for `/api/call`, set upstream connection and body timeouts, limit login traffic and exclude cookies, request bodies and credentials from logs. A minimal [Caddy reverse proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) configuration is shown below.

```caddyfile
scripts.example.org {
    reverse_proxy 127.0.0.1:8787
}
```

4. Open your HTTPS URL in a fresh browser session. Confirm you see a sign-in prompt, sign in, save a test project, reload and verify its title and text. Sign out, reload and verify access requires signing in again. Check the source download from the same hostname.

The Rust listener speaks HTTP. Configuring an HTTPS origin enables secure cookies and origin checks. Your proxy terminates TLS. Keep the listener inaccessible from untrusted networks even when testing on a LAN.

## Run with Docker

Build from a clean, reviewed source tree. The image compiles the browser and server separately, runs as UID/GID 10001, and bundles its source at `/source`. The [named volumes](https://docs.docker.com/engine/storage/volumes/) below persist independently of the container. Store the verifier separately and mount it read-only when serving.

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

## Configuration

| Environment variable | Native default | Purpose |
| --- | --- | --- |
| `PLOTEMA_BIND` | `127.0.0.1:8787` | Numeric IP address and port. A non-loopback bind requires an HTTPS origin. |
| `PLOTEMA_ORIGIN` | HTTP loopback address derived from bind | Exact external origin. Use a single host without a path. |
| `PLOTEMA_DB` | `data/plotema.sqlite3` | SQLite file on local disk. Parent directories are created as needed. |
| `PLOTEMA_DIST` | `dist` | Public Vite build directory containing `index.html`. |
| `PLOTEMA_PASSWORD_HASH_FILE` | unset | Path to the private verifier file. |
| `PLOTEMA_PASSWORD` | unset | Test-only alternative to the hash file. A plaintext environment variable can appear in process and container inspection. Set exactly one credential option. |
| `PLOTEMA_SOURCE` | unset | Public source archive. An explicitly configured missing file prevents startup. |

Paths are relative to the process working directory. Protect the database and verifier with service-account permissions. Keep them outside the public directory and build inputs. Serve only trusted build output, without symlinks to external files. Projects and their history are stored unencrypted on disk. Use encrypted storage and encrypted backups for confidential scripts.

## Sessions and operational limits

- The server throttles the single workspace to ten sign-in attempts per rolling minute with up to two concurrent [Argon2id verifications](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html). These limits are shared across clients, so apply per-client limits at your gateway as well.
- Each sign-in creates a random 256-bit token in an HttpOnly, SameSite=Strict cookie. HTTPS adds Secure and the `__Host-` prefix. Up to 128 sessions stay in process memory for at most 12 hours. Signing out revokes the current token. See [OWASP session guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) and [cookie prefix semantics](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie).
- Every POST must carry the configured [origin](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html#using-standard-headers-to-verify-origin). The server compares the request host against the configured hostname and ignores forwarded host headers. A `403` usually indicates the wrong URL or proxy configuration. Use the same origin for the UI and API.
- Login accepts up to 8 KiB of JSON. Project requests accept up to 16 MiB to accommodate JSON escaping. A stored project is limited to 8 MiB of compact JSON. Run one server process per workspace. SQLite writes and project commands share a serialized store. The server accepts eight concurrent project requests and returns HTTP 503 when all slots are occupied.
- `GET /api/session` reports sign-in state without exposing projects. `POST /api/login` accepts `{"password":"…"}`. `POST /api/call` accepts `{"action":"list","payload":{}}` and other core commands after sign-in. `POST /api/logout` revokes the cookie. API responses use `Cache-Control: no-store`.

## Backup and recovery

Use a SQLite-aware snapshot such as [VACUUM INTO](https://www.sqlite.org/backup.html), or stop the process cleanly and back up the whole data directory. Keep any [write-ahead log](https://www.sqlite.org/wal.html) with the database. A single JSON export contains one project snapshot and omits the revision history.

For a native installation with the SQLite CLI, use a unique output filename in a protected directory.

```sh
umask 077
mkdir -p backups
snapshot="backups/plotema-$(date -u +%Y%m%dT%H%M%SZ).sqlite3"
sqlite3 data/plotema.sqlite3 "VACUUM INTO '$snapshot';"
sqlite3 "$snapshot" 'PRAGMA integrity_check;'
```

Expect `ok`. Copy the snapshot to separate protected storage. Test recovery using a copy in a fresh directory, a separate `PLOTEMA_DB` and a different loopback port. Check projects, revision history and a sample export before switching the service to the recovered file. Keep the previous data intact until verified. For the Docker setup, take a complete snapshot of the stopped data volume and restore it into a fresh volume with the same ownership.

## Offer the corresponding source

[AGPL-3.0 section 13](https://spdx.org/licenses/AGPL-3.0-only.html) covers remote access to modified versions. Give remote users a prominent free download of the source that corresponds to the running build, including build scripts and modifications. Preserve the license and third-party notices.

The [Docker build context](https://docs.docker.com/build/concepts/context/#negating-matches) and native archive use the same list of individual public files in `.dockerignore`. Review the list whenever you add build inputs. If a local change adds new source files, add their exact paths before packaging. Use a clean, reviewed checkout. The Docker image sets the archive path automatically.

For a native server run `npm run source` with Node.js 24.2+ or 26 and tar on the path. Review the listing with `tar -tzf target/source.tar.gz` and check that the extracted sources rebuild your version. Place the archive in a dedicated read-only location outside the application data directory. Set `PLOTEMA_SOURCE` to that file and restart the server. The server serves the configured file without authentication at `/source`. Files in the working directory are never automatically selected for this endpoint.
