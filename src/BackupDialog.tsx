import { useState, useRef, useEffect, useLayoutEffect, useContext } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Clock,
  FolderOpen,
  FileCheck2,
  HardDrive,
  History,
  RotateCw,
  ShieldCheck,
  TriangleAlert,
  X,
} from "lucide-react"
import {
  backup,
  type BackupReport,
  type BackupSelection,
  type BackupStatus,
  type BackupProps,
} from "./BackupAccess"
import { useT, Language, failure, type Key } from "./i18n"
import { Icon, Picker } from "./ui"
import { Windowed } from "./Windowed"
import "./backup.css"

type Screen =
  | { kind: "main" }
  | { kind: "report"; item: BackupSelection; saved: boolean }
  | { kind: "restored"; path: string }
  | { kind: "setup" }
const interval: Record<number, Key> = {
  15: "backupFifteen",
  60: "backupHourly",
  360: "backupSix",
  1440: "backupDaily",
}
const counts = [
  ["projects", "projects"],
  ["archived", "archived"],
  ["revisions", "backupRevisions"],
  ["media", "backupMedia"],
  ["threads", "backupThreads"],
  ["recordings", "backupTakes"],
] as const
function when(r: BackupReport, lang: string) {
  return new Date(r.createdAt).toLocaleString(lang, { dateStyle: "medium", timeStyle: "medium" })
}
function size(r: BackupReport, lang: string) {
  const n = r.bytes < 1048576 ? 1 : r.bytes < 1073741824 ? 2 : 3
  return (
    (r.bytes / 1024 ** n).toLocaleString(lang, { maximumFractionDigits: 2 }) +
    " " +
    ["", "KiB", "MiB", "GiB"][n]
  )
}
function Details({ item, saved }: { item: BackupSelection; saved: boolean }) {
  const t = useT(),
    lang = useContext(Language),
    r = item.report
  return (
    <>
      <div className="bk-file">
        <div className="row">
          <ShieldCheck size={18} />
          <strong>{t(saved ? "backupSaved" : "backupVerified")}</strong>
          <span className="spacer" />
          {size(r, lang)}
        </div>
        <time>{when(r, lang)}</time>
        <p dir="auto">{item.path}</p>
      </div>
      <dl className="bk-stats">
        {counts.map(([field, label]) => (
          <div key={field}>
            <dt>{t(label)}</dt>
            <dd>{r[field].toLocaleString(lang)}</dd>
          </div>
        ))}
      </dl>
      <div className="bk-digest">
        <small>SHA-256</small>
        <code dir="ltr">{r.sha256}</code>
      </div>
      {r.managed ? (
        <p className="bk-warning row">
          <TriangleAlert />
          {t("backupManaged")}
        </p>
      ) : (
        <p>{t("backupRestoreHint")}</p>
      )}
    </>
  )
}

export default function BackupDialog({ close, flush }: BackupProps) {
  const t = useT(),
    lang = useContext(Language)
  const [screen, show] = useState<Screen>({ kind: "main" })
  const [data, set] = useState<BackupStatus>()
  const [busy, work] = useState(false),
    running = useRef(false)
  const [error, warn] = useState<unknown>()
  const [minutes, frequency] = useState(60),
    [keep, limit] = useState(7)
  const body = useRef<HTMLDivElement>(null)
  const task = async (fn: () => Promise<void>) => {
    if (running.current) return
    running.current = true
    warn(undefined)
    work(true)
    try {
      await fn()
    } catch (e) {
      warn(e)
    } finally {
      work(false)
      running.current = false
    }
  }
  async function refresh() {
    const value = await backup<BackupStatus>({ kind: "status" })
    if (value) set(value)
  }
  useEffect(() => {
    void task(refresh)
  }, [])
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0
  }, [screen])
  const s = data?.schedule
  function back() {
    warn(undefined)
    show({ kind: "main" })
    void task(refresh)
  }
  const editing = screen.kind === "setup"
  async function schedule(action: "run" | "configure" | "disable", choose = false) {
    try {
      if (action !== "disable") await flush?.()
      const next = await backup<BackupStatus>(
        action === "configure" ? { kind: action, minutes, keep, choose } : { kind: action },
      )
      if (next) {
        set(next)
        show({ kind: "main" })
      }
    } catch (err) {
      await refresh().catch(() => {})
      throw err
    } finally {
      window.dispatchEvent(new Event("backup-status"))
    }
  }
  async function inspect(digest?: string) {
    const value = await backup<BackupSelection>({ kind: "inspect", digest })
    if (value) show({ kind: "report", item: value, saved: false })
  }
  const errorCode = s?.error
  const destination = s?.folder
  const entries = s?.entries ?? []
  const browse = () =>
    task(async () => {
      if (await backup({ kind: "browse" })) close()
    })
  const create = () =>
    task(async () => {
      await flush?.()
      const value = await backup<BackupSelection>({ kind: "create" })
      if (value) show({ kind: "report", item: value, saved: true })
    })
  const configure = () => {
    frequency(s?.minutes ?? 60)
    limit(s?.keep ?? 7)
    show({ kind: "setup" })
    warn(undefined)
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(v) => {
        if (!v && !busy) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="bk-shell">
        <Modal.Dialog className="bk-dialog" aria-busy={busy} aria-label={t("backupTitle")}>
          <Modal.Header>
            {screen.kind === "main" ? (
              <HardDrive size={19} />
            ) : (
              <Icon label={t("back")} disabled={busy} run={back}>
                <ArrowLeft />
              </Icon>
            )}
            <Modal.Heading>{t("backupTitle")}</Modal.Heading>
            <span className="spacer" />
            <Icon disabled={busy} label={t("close")} run={close}>
              <X />
            </Icon>
          </Modal.Header>
          <Modal.Body ref={body}>
            {screen.kind === "main" && (
              <>
                {data && (
                  <div className="bk-location">
                    <small>{t(data.recovered ? "backupRecovered" : "backupHome")}</small>
                    <p dir="auto">{data.workspace}</p>
                  </div>
                )}
                {data && !data.available ? (
                  <p className="bk-warning row">
                    <TriangleAlert />
                    {t("backupUnavailable")}
                  </p>
                ) : (
                  <p>{t("backupInfo")}</p>
                )}
                <div className="row bk-controls">
                  {!!data?.available && (
                    <Button size="sm" isDisabled={busy} onPress={create}>
                      <HardDrive />
                      {t("backupNow")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={busy}
                    onPress={() => void task(() => inspect())}
                  >
                    <FileCheck2 />
                    {t("backupInspect")}
                  </Button>
                  <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => void browse()}>
                    <FolderOpen />
                    {t("backupBrowse")}
                  </Button>
                </div>
                <section className="bk-schedule">
                  <div className="row bk-line">
                    <Clock size={17} />
                    <h3>{t("backupHistory")}</h3>
                    <span className="spacer" />
                    <Icon label={t("backupRefresh")} run={() => void task(refresh)} disabled={busy}>
                      <RotateCw />
                    </Icon>
                  </div>
                  {s && (
                    <>
                      <div className="row bk-line">
                        <div className="bk-summary">
                          <strong>
                            <i data-on={s.enabled && !errorCode} />
                            {t(s.enabled ? "backupRunning" : "backupStopped")}
                          </strong>
                          {s.enabled && (
                            <p>
                              {t(interval[s.minutes])} · {t("backupKeep")} {s.keep}
                            </p>
                          )}
                        </div>
                        <span className="spacer" />
                        {s.enabled && data.available && (
                          <Button
                            size="sm"
                            variant="secondary"
                            isDisabled={busy}
                            onPress={() => void task(() => schedule("run"))}
                          >
                            {t("backupRun")}
                          </Button>
                        )}
                        {data.available && (
                          <Button
                            size="sm"
                            variant="secondary"
                            isDisabled={busy || errorCode === "backupConfig"}
                            onPress={configure}
                          >
                            {t(s.enabled ? "backupManage" : "backupSetup")}
                            <ChevronRight />
                          </Button>
                        )}
                      </div>
                      {destination ? (
                        <div className="bk-location">
                          <small>{t("folder")}</small>
                          <p dir="auto">{destination}</p>
                        </div>
                      ) : (
                        <p>{t("backupAutoInfo")}</p>
                      )}
                      {errorCode && !error && (
                        <p role="alert" className="bk-warning row">
                          <TriangleAlert />
                          {failure(t, { code: errorCode })}
                        </p>
                      )}
                      {!entries.length && s.enabled && !errorCode && <p>{t("backupEmpty")}</p>}
                      {entries.length > 0 && (
                        <div className="bk-history">
                          <Windowed items={entries} size={5} label={t("backupHistory")}>
                            {(r) => (
                              <Button
                                variant="ghost"
                                key={r.sha256}
                                aria-label={t("backupInspect") + " · " + when(r, lang)}
                                isDisabled={busy}
                                className="bk-entry"
                                onPress={() => void task(() => inspect(r.sha256))}
                              >
                                <History size={15} />
                                <time>{when(r, lang)}</time>
                                <small>
                                  {r.projects} {t("projects")} · {r.revisions} {t("backupRevisions")}
                                </small>
                                <span>{size(r, lang)}</span>
                                <ChevronRight size={14} />
                              </Button>
                            )}
                          </Windowed>
                        </div>
                      )}
                    </>
                  )}
                </section>
              </>
            )}
            {editing && (
              <>
                <h3>{t(s?.enabled ? "backupManage" : "backupSetup")}</h3>
                <p>{t("backupAutoInfo")}</p>
                <div className="bk-inputs">
                  <Picker
                    label={t("backupEvery")}
                    value={String(minutes)}
                    change={(v) => frequency(Number(v))}
                    options={Object.fromEntries(Object.entries(interval).map(([v, key]) => [v, t(key)]))}
                  />
                  <Picker
                    label={t("backupKeep")}
                    value={String(keep)}
                    change={(v) => limit(Number(v))}
                    options={{ 3: "3", 7: "7", 14: "14", 30: "30" }}
                  />
                </div>
                <p>{t("backupRotation")}</p>
                {destination && (
                  <div className="bk-location">
                    <small>{t("folder")}</small>
                    <p dir="auto">{destination}</p>
                  </div>
                )}
                {destination && <p>{t("backupFolderInfo")}</p>}
                {s?.enabled && (
                  <div>
                    <Button
                      size="sm"
                      variant="ghost"
                      isDisabled={busy}
                      onPress={() => void task(() => schedule("disable"))}
                    >
                      {t("backupPause")}
                    </Button>
                  </div>
                )}
              </>
            )}
            {screen.kind === "report" && <Details {...screen} />}
            {screen.kind === "restored" && (
              <>
                <h3 className="row">
                  <Check />
                  {t("backupRestored")}
                </h3>
                <div className="bk-location">
                  <small>{t("folder")}</small>
                  <p dir="auto">{screen.path}</p>
                </div>
                <p>{t("backupRestoredHint")}</p>
              </>
            )}
            <p className="bk-privacy row">
              <ShieldCheck />
              {t("backupPrivacy")}
            </p>
          </Modal.Body>
          {(busy || !!error || screen.kind !== "main") && (
            <Modal.Footer>
              {busy ? (
                <div role="status" className="row">
                  <Spinner size="sm" />
                  {t("backupWorking")}
                </div>
              ) : (
                <>
                  {!!error && (
                    <p className="bk-warning row" role="alert">
                      <TriangleAlert />
                      {failure(t, error)}
                    </p>
                  )}
                  {screen.kind === "main" && !!error && !data && (
                    <Button size="sm" onPress={() => void task(refresh)}>
                      {t("retry")}
                    </Button>
                  )}
                  {editing && (
                    <>
                      <Button
                        size="sm"
                        variant={destination ? "secondary" : "primary"}
                        onPress={() => void task(() => schedule("configure", true))}
                      >
                        <FolderOpen />
                        {t("backupFolder")}
                      </Button>
                      {destination && (
                        <Button size="sm" onPress={() => void task(() => schedule("configure"))}>
                          {t("save")}
                        </Button>
                      )}
                    </>
                  )}
                  {screen.kind === "report" && !screen.item.report.managed && (
                    <Button
                      size="sm"
                      onPress={() =>
                        void task(async () => {
                          const result = await backup<{ path: string }>({
                            kind: "restore",
                            digest: screen.item.report.sha256,
                          })
                          if (result) show({ kind: "restored", path: result.path })
                        })
                      }
                    >
                      <History />
                      {t("backupRestore")}
                    </Button>
                  )}
                  {screen.kind === "restored" && (
                    <Button
                      size="sm"
                      onPress={() =>
                        void task(async () => {
                          if (await backup({ kind: "launch" })) close()
                        })
                      }
                    >
                      {t("backupLaunch")}
                      <ArrowUpRight />
                    </Button>
                  )}
                </>
              )}
            </Modal.Footer>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
