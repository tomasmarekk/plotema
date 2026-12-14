import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { resolve } from "node:path"
import { mkdtempSync } from "node:fs"
import { inflateSync } from "node:zlib"
import { DatabaseSync } from "node:sqlite"

if (process.platform !== "win32") throw Error("This smoke test requires Windows WebView2.")
const dir = mkdtempSync(resolve("target", "desktop-test-"))
// Only the spawned binary and a fresh profile are used. The native title is
// assigned on completion of the Rust save/get call invoked by the webview.
function launch() {
  const output = execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `
    $app=Start-Process -FilePath (Resolve-Path target/release/plotema.exe) -PassThru -WindowStyle Hidden
    try {
      $deadline=(Get-Date).AddSeconds(18)
      do {
        Start-Sleep -Milliseconds 150
        $app.Refresh()
      } while (!$app.HasExited -and $app.MainWindowTitle -notlike 'The Last Signal*' -and (Get-Date) -lt $deadline)
      if ($app.HasExited -or $app.MainWindowTitle -notlike 'The Last Signal*') { throw 'No loaded document' }
      Write-Output 'Loaded'
    } finally {
      if (!$app.HasExited) {
        if (!$app.CloseMainWindow() -or !$app.WaitForExit(8000)) { throw 'Close failed' }
        if ($app.ExitCode -ne 0) { throw 'Abnormal shutdown' }
      }
    }
  `,
    ],
    {
      env: { ...process.env, PLOTEMA_WORKSPACE: dir, WEBVIEW2_USER_DATA_FOLDER: resolve(dir, "profile") },
      encoding: "utf8",
      windowsHide: true,
    },
  )
  assert.match(output, /Loaded/)
  const db = new DatabaseSync(resolve(dir, "workspace.sqlite3"), { readOnly: true })
  try {
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok")
    const rows = db.prepare("SELECT document FROM revisions").all()
    assert.equal(rows.length, 1)
    const project = JSON.parse(inflateSync(rows[0].document))
    assert.equal(project.title, "The Last Signal")
    assert.equal(project.scenes.length, 8)
    return project
  } finally {
    db.close()
  }
}
const first = launch()
assert.deepEqual(launch(), first)
console.log("Windows desktop passed. Initial save, close, reopen and SQLite integrity verified.")
