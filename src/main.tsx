import { invoke } from "@tauri-apps/api/core"
import type { DraftList } from "./draftJournal"
import { createRoot } from "react-dom/client"
import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react"
import { Button, Link, Spinner, Input, Label, TextField, I18nProvider } from "@heroui/react"
import { bindSession, desktop, login, logout, session, type Session, type Failure } from "./api"
import { Language, Messages, failure, languages, useLanguage, useT } from "./i18n"
import { preferences, type Preferences } from "./dialogs"
import { readWritingKeys } from "./writingKeys"
import { BackupAccess, BackupButton } from "./BackupAccess"
import { Library } from "./Library"
import { Workspace } from "./Workspace"
import { initialProject } from "./useWorkspace"
import { useDesktopControl } from "./desktopControl"
import { Field, Popup } from "./ui"
import type { Project } from "./model"
import type { ScriptEntry, WritingVisit } from "./writingHistory"
import "./style.css"
import "./workspace.css"

const DraftRecovery = lazy(() => import("./DraftRecovery"))
const ManagedStudio = lazy(() => import("./ManagedStudio").then((m) => ({ default: m.ManagedStudio })))
const Reviewer = lazy(() => import("./Reviewer").then((m) => ({ default: m.Reviewer })))

function SignIn({ again, done, auth }: { again: boolean; done: (s: Session) => void; auth: Session }) {
  const [password, set] = useState("")
  const [username, identify] = useState(auth.user?.username ?? "")
  const t = useT()
  const named = auth.named
  return (
    <Popup
      title="Plotema"
      button={t("login")}
      submit={async () => {
        try {
          done(await login(password, named ? username.trim() : undefined))
        } catch (e) {
          if (named && (e as Failure)?.code === "unauthorized") throw { code: "teamLoginError" }
          throw e
        }
      }}
      disabled={!password || (named && !username.trim())}
    >
      <div className="session-lock" hidden />
      {again && <p>{t("signInAgain")}</p>}
      {named && (
        <TextField
          fullWidth
          isRequired
          isReadOnly={!!auth.user}
          autoComplete="username"
          value={username}
          onChange={identify}
          autoFocus={!auth.user}
        >
          <Label>{t("teamUsername")}</Label>
          <Input maxLength={64} />
        </TextField>
      )}
      <Field
        focus={!named || !!auth.user}
        required
        secret
        label={t(named ? "teamPassword" : "password")}
        value={password}
        change={set}
      />
      {auth.sourceAvailable && <Link href="/source">{t("source")}</Link>}
    </Popup>
  )
}
function Studio({ prefs, set }: { prefs: Preferences; set: (p: Preferences) => void }) {
  const t = useT()
  const [auth, authorize] = useState<Session>(),
    [initial, load] = useState<Project | null>(),
    [error, fail] = useState<unknown>()
  const [key, reset] = useState(0)
  const [recovery, showRecovery] = useState(false)
  const [drafts, showDrafts] = useState(false)
  const [paged, seedPaged] = useState<ScriptEntry>()
  const [initialScene, seedScene] = useState<string>()
  const [initialVisit, seedVisit] = useState<WritingVisit>()
  const [initialReview, seedReview] = useState<import("./WritingInbox").ReviewOrigin>()
  const open = (
    p: Project | null,
    sceneId?: string,
    _granted?: import("./projectAccess").Access,
    origin?: import("./WritingInbox").ReviewOrigin,
    visit?: WritingVisit,
  ) => {
    seedPaged(undefined)
    seedReview(origin)
    seedScene(sceneId)
    seedVisit(visit)
    load(p)
    reset((k) => k + 1)
  }
  useDesktopControl(initial !== undefined || !!error, {
    library: initial === null && !drafts && !error,
    open,
    paged(entry) {
      open(null)
      seedPaged(entry)
    },
  })
  async function connect(next?: Session) {
    try {
      fail(null)
      const s = next ?? (await session())
      const sameUser =
        s.managed === auth?.managed &&
        s.user?.username === auth?.user?.username &&
        s.user?.role === auth?.user?.role
      if (!sameUser) {
        seedPaged(undefined)
        seedReview(undefined)
        seedScene(undefined)
        seedVisit(undefined)
        load(undefined)
      }
      bindSession(s)
      authorize(s)
      if (
        s.authenticated &&
        !s.managed &&
        s.user?.role !== "reviewer" &&
        (!sameUser || initial === undefined)
      ) {
        const first = await initialProject()
        if (desktop) {
          try {
            const list = await invoke<DraftList>("draft_recovery", { request: { kind: "list" } })
            showDrafts(!!list.entries.length || !!list.damaged)
          } catch {
            // Recovery storage may be unavailable while ordinary saving works.
            showDrafts(true)
          }
        }
        load(first)
      }
    } catch (err) {
      fail(err)
    }
  }
  useEffect(() => {
    void connect()
    const expire = () => authorize((prev) => ({ ...prev!, authenticated: false }))
    window.addEventListener("expired", expire)
    return () => window.removeEventListener("expired", expire)
  }, [])
  const signOut = async () => {
    if (!desktop) {
      const next = await logout()
      authorize(next)
      bindSession(next)
      load(undefined)
      localStorage.removeItem("project")
    }
  }
  const locked = auth && !auth.authenticated
  const settings = { prefs, set, signOut, sourceAvailable: !!auth?.sourceAvailable, user: auth?.user }
  return (
    <>
      {locked && <SignIn again={!!initial || !!auth.user} auth={auth} done={(s) => void connect(s)} />}
      {auth?.user && (auth.managed || auth.user.role === "reviewer") ? (
        <div className="studio" inert={!!locked}>
          <Suspense
            fallback={
              <div className="loading">
                <Spinner aria-label={t("loading")} />
              </div>
            }
          >
            {auth.managed ? (
              <ManagedStudio
                key={auth.user.username + "/" + auth.user.role}
                user={auth.user}
                settings={settings}
              />
            ) : (
              <Reviewer key={auth.user.username} user={auth.user} settings={settings} />
            )}
          </Suspense>
        </div>
      ) : desktop && drafts ? (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <DraftRecovery
            close={() => showDrafts(false)}
            open={(project) => {
              showDrafts(false)
              open(project)
            }}
          />
        </Suspense>
      ) : initial ? (
        <div className="studio" inert={!!locked}>
          <Workspace
            key={key}
            initial={initial}
            initialScene={initialScene}
            initialVisit={initialVisit}
            expanded={(entry) => {
              open(null)
              seedPaged(entry)
            }}
            initialReview={initialReview}
            open={open}
            settings={settings}
          />
        </div>
      ) : (
        !locked &&
        (initial === null ? (
          <Library key={key} initialPreview={paged} resume={prefs.resume} user={settings.user} shared={!desktop && !settings.user}
            open={(p, sceneId, visit) => open(p, sceneId, undefined, undefined, visit)} />
        ) : (
          <div className="loading">
            {error ? (
              <>
                <p role="alert">{failure(t, error)}</p>
                <Button onPress={() => void connect()}>{t("retry")}</Button>
                <BackupButton run={() => showRecovery(true)} />
                {recovery && <BackupAccess close={() => showRecovery(false)} />}
              </>
            ) : (
              <Spinner aria-label={t("loading")} />
            )}
          </div>
        ))
      )}
    </>
  )
}

function App() {
  const [prefs, set] = useState<Preferences>(() => {
    try {
      const saved = { ...preferences, ...JSON.parse(localStorage.getItem("preferences") || "{}") }
      if (typeof saved.language !== "string" || !Object.hasOwn(languages, saved.language))
        saved.language = preferences.language
      if (!["all", "headings", "manual"].includes(saved.writing)) saved.writing = preferences.writing
      if (!["scene", "group", "all"].includes(saved.scriptView)) saved.scriptView = preferences.scriptView
      if (!["off", "upper", "middle"].includes(saved.typewriter)) saved.typewriter = preferences.typewriter
      saved.writingKeys = readWritingKeys(saved.writingKeys)
      saved.keyHints = saved.keyHints === true
      saved.resume = saved.resume === true
      return saved
    } catch {
      return preferences
    }
  })
  const { language, messages } = useLanguage(prefs.language)
  useLayoutEffect(() => {
    document.documentElement.lang = language
  }, [language])
  useLayoutEffect(() => {
    const root = document.documentElement
    root.className = prefs.theme
    root.dataset.theme = prefs.theme
    root.dataset.size = prefs.size
    root.dataset.font = prefs.font
    localStorage.setItem("preferences", JSON.stringify(prefs))
  }, [prefs])
  return (
    <Language.Provider value={language}>
      <Messages.Provider value={messages}>
        <I18nProvider locale={language}>
          <Studio prefs={prefs} set={set} />
        </I18nProvider>
      </Messages.Provider>
    </Language.Provider>
  )
}
createRoot(document.getElementById("root")!).render(<App />)
