import { createRoot } from "react-dom/client"
import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react"
import { Button, Link, Spinner, Input, Label, TextField } from "@heroui/react"
import { bindSession, desktop, login, logout, session, type Session, type Failure } from "./api"
import { Language, failure, useT } from "./i18n"
import { preferences, type Preferences } from "./dialogs"
import { Library } from "./Library"
import { Workspace } from "./Workspace"
import { initialProject } from "./useWorkspace"
import { Field, Popup } from "./ui"
import type { Project } from "./model"
import "./style.css"
import "./workspace.css"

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
  const open = (p: Project | null) => {
    load(p)
    reset((k) => k + 1)
  }
  async function connect(next?: Session) {
    try {
      fail(null)
      const s = next ?? (await session())
      const sameUser =
        s.managed === auth?.managed &&
        s.user?.username === auth?.user?.username &&
        s.user?.role === auth?.user?.role
      if (!sameUser) load(undefined)
      bindSession(s)
      authorize(s)
      if (
        s.authenticated &&
        !s.managed &&
        s.user?.role !== "reviewer" &&
        (!sameUser || initial === undefined)
      )
        load(await initialProject())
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
      ) : initial ? (
        <div className="studio" inert={!!locked}>
          <Workspace key={key} initial={initial} open={open} settings={settings} />
        </div>
      ) : (
        !locked &&
        (initial === null ? (
          <Library open={open} />
        ) : (
          <div className="loading">
            {error ? (
              <>
                <p role="alert">{failure(t, error)}</p>
                <Button onPress={() => void connect()}>{t("retry")}</Button>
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
      return { ...preferences, ...JSON.parse(localStorage.getItem("preferences") || "{}") }
    } catch {
      return preferences
    }
  })
  useLayoutEffect(() => {
    const root = document.documentElement
    root.className = prefs.theme
    root.dataset.theme = prefs.theme
    root.lang = prefs.language
    root.dataset.size = prefs.size
    root.dataset.font = prefs.font
    localStorage.setItem("preferences", JSON.stringify(prefs))
  }, [prefs])
  return (
    <Language.Provider value={prefs.language}>
      <Studio prefs={prefs} set={set} />
    </Language.Provider>
  )
}
createRoot(document.getElementById("root")!).render(<App />)
