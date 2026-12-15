import { lazy, Suspense, useState, useEffect } from "react"
import { Button, Spinner } from "@heroui/react"
import { HardDrive, FolderClock, TriangleAlert } from "lucide-react"
import { invoke } from "@tauri-apps/api/core"
import { desktop } from "./api"
import { useT } from "./i18n"

export interface BackupReport {
  createdAt: number
  bytes: number
  projects: number
  archived: number
  revisions: number
  media: number
  threads: number
  recordings: number
  managed: boolean
  sha256: string
}
export interface BackupStatus {
  available: boolean
  workspace: string
  recovered: boolean
  schedule: {
    enabled: boolean
    folder?: string
    minutes: number
    keep: number
    entries: (BackupReport & { name: string })[]
    error?: string
  }
}
export type BackupSelection = { report: BackupReport; path: string }
type Request =
  | { kind: "create" | "run" | "disable" | "launch" | "browse" | "status" }
  | { kind: "inspect"; digest?: string }
  | { kind: "restore"; digest: string }
  | { kind: "configure"; minutes: number; keep: number; choose: boolean }

// Never route these requests through the project API or supply an OS path.
export function backup<T>(request: Request) {
  if (!desktop) return Promise.reject({ code: "forbidden" })
  return invoke<T | null>("workspace_backup", { request })
}

const Dialog = lazy(() => import("./BackupDialog"))
export type BackupProps = { close: () => void; flush?: () => Promise<unknown> }

export function BackupAccess(props: BackupProps) {
  if (!desktop) return null
  return (
    <Suspense fallback={<Spinner size="sm" />}>
      <Dialog {...props} />
    </Suspense>
  )
}
export function BackupButton({ run }: { run: () => void }) {
  const t = useT()
  if (!desktop) return null
  return (
    <Button variant="secondary" onPress={run}>
      <HardDrive />
      {t("backupTitle")}
    </Button>
  )
}

export function BackupIndicator({ run }: { run: () => void }) {
  const t = useT()
  const [problem, set] = useState(false)
  const [copy, setCopy] = useState(false)
  useEffect(() => {
    if (!desktop) return
    let alive = true,
      waiting = false
    const check = async () => {
      if (waiting) return
      waiting = true
      try {
        const data = await backup<BackupStatus>({ kind: "status" })
        if (alive) {
          set(!!data?.schedule.error)
          setCopy(!!data?.recovered)
        }
      } catch {
        if (alive) set(true)
      } finally {
        waiting = false
      }
    }
    void check()
    const timer = window.setInterval(check, 60000)
    window.addEventListener("backup-status", check)
    return () => {
      alive = false
      window.clearInterval(timer)
      window.removeEventListener("backup-status", check)
    }
  }, [])
  if (!copy && !problem) return null
  const label = t(problem ? "backupError" : "backupRecovered")
  return (
    <Button
      variant="secondary"
      size="sm"
      onPress={run}
      aria-label={label}
      className={"backup-indicator" + (problem ? " backup-alert" : "")}
    >
      {problem ? <TriangleAlert /> : <FolderClock />}
      <span>{label}</span>
    </Button>
  )
}
