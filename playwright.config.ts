import { defineConfig } from "@playwright/test"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { resolve } from "node:path"

const address = "127.0.0.1:18787"
const url = "http://" + address
const db = resolve("target", "e2e", randomUUID() + ".sqlite3")
const bin = resolve("target", "release", "plotema-server" + (process.platform === "win32" ? ".exe" : ""))
const channel = existsSync("C:/Program Files/Google/Chrome/Application/chrome.exe") ? "chrome" : undefined
const password = (process.env.PLOTEMA_TEST_SECRET ??= randomUUID())
export default defineConfig({
  testDir: "./tests",
  testMatch: /.*\.spec\.ts/,
  workers: 1,
  timeout: 30000,
  use: { baseURL: url, viewport: { width: 1440, height: 960 }, channel, screenshot: "only-on-failure" },
  webServer: {
    command: '"' + bin + '"',
    url: url + "/api/session",
    env: { PLOTEMA_BIND: address, PLOTEMA_ORIGIN: url, PLOTEMA_PASSWORD: password, PLOTEMA_DB: db },
    reuseExistingServer: false,
  },
})
