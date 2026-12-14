import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { Check, ChevronDown, Crown, RefreshCw, ShieldCheck, UserPlus, Users, X } from "lucide-react"
import { call, type Failure, type TeamUser } from "./api"
import { failure, useT } from "./i18n"
import {
  accessFor,
  findPeople,
  grant,
  roleKey,
  roster,
  transfer,
  updatedAccess,
  type AccessCheck,
  type Person,
  type Policy,
} from "./projectAccess"
import { Field, Icon, Menu, Popup } from "./ui"
import { Windowed } from "./Windowed"

type Props = {
  user: TeamUser
  id: string
  title: string
  close: () => void
  changed: AccessCheck
}
export function ProjectAccessDialog({ user, id, title, close, changed }: Props) {
  const t = useT()
  const [base, setBase] = useState<Policy>()
  const [draft, setDraft] = useState<Policy>()
  const [query, search] = useState("")
  const [target, confirm] = useState<Person | null>()
  const [problem, report] = useState<unknown>()
  const [attempt, reload] = useState(0)
  const [saving, setSaving] = useState(false)
  const [stale, conflict] = useState(false)
  useEffect(() => {
    let cancelled = false
    report(null)
    setDraft(undefined)
    confirm(undefined)
    conflict(false)
    call<Policy>("projectAccess", { id })
      .then((policy) => {
        if (cancelled) return
        setBase(policy)
        setDraft(policy)
      })
      .catch((e) => {
        if (!cancelled) report(e)
      })
    return () => {
      cancelled = true
    }
  }, [id, attempt])
  const people = useMemo(() => (draft ? roster(draft) : []), [draft])
  const matches = findPeople(people, query)
  const members = matches.filter((p) => p.access || p.role === "admin")
  const available = matches.filter((p) => !p.access && p.role !== "admin")
  const invalid = people.some((p) => p.invalid)
  const modified =
    draft && base && JSON.stringify(updatedAccess(id, base)) !== JSON.stringify(updatedAccess(id, draft))
  const owner = people.find((p) => p.access === "owner")
  const transferPending = target !== undefined
  const locked = stale || saving || transferPending
  const prompt = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (stale || transferPending) prompt.current?.focus()
  }, [stale, transferPending])
  const refresh = () => {
    search("")
    reload((n) => n + 1)
  }
  async function save() {
    if (!draft || locked || invalid || !modified) return
    setSaving(true)
    report(null)
    try {
      const latest = await call<Policy>("updateProjectAccess", updatedAccess(id, draft))
      changed(accessFor(latest, user))
      close()
    } catch (error) {
      if ((error as Failure)?.code === "conflict") conflict(true)
      else report(error)
    } finally {
      setSaving(false)
    }
  }
  function person(p: Person) {
    if (!draft) return null
    const { displayName, username, access, role } = p
    const admin = role === "admin"
    const isOwner = access === "owner"
    const canTransfer = !!role && role !== "reviewer" && !isOwner
    const canClear = isOwner && user.role === "admin"
    const menu = [
      ...(!isOwner && role === "editor"
        ? (["reviewer", "editor"] as const).map((level) => ({
            id: level,
            label: t(roleKey[level]),
            icon: access === level ? <Check /> : undefined,
          }))
        : []),
      ...(canTransfer ? [{ id: "owner", label: t("accessTransfer"), icon: <Crown /> }] : []),
      ...(canClear ? [{ id: "clear", label: t("accessClear"), danger: true }] : []),
    ]
    const caption = admin ? t("teamAdmin") : access ? t(roleKey[access]) : ""
    return (
      <div key={username} className="person-row" data-invalid={p.invalid}>
        <div className="person-id">
          <strong className="ellipsis" title={displayName}>
            {displayName}
          </strong>
          <small className="ellipsis" title={"@" + username}>
            @{username}
          </small>
        </div>
        {isOwner && <Crown size={15} aria-label={t("accessOwner")} />}
        {admin && <ShieldCheck size={15} aria-label={t("teamAdmin")} />}
        {!access && !admin ? (
          <Button
            size="sm"
            variant="tertiary"
            aria-label={t("add") + " · " + displayName}
            onPress={() => setDraft(grant(draft, username))}
          >
            <UserPlus />
            {t("add")}
          </Button>
        ) : (
          <>
            {menu.length ? (
              <Menu
                label={t("accessRole") + " · " + displayName}
                style="role-menu"
                items={menu}
                select={(level) => {
                  if (level === "owner") confirm(p)
                  else if (level === "clear") confirm(null)
                  else if (level === "editor" || level === "reviewer") setDraft(grant(draft, username, level))
                }}
              >
                {caption}
                <ChevronDown />
              </Menu>
            ) : (
              <span className="role-caption">{caption}</span>
            )}
            {access && !isOwner ? (
              <Icon
                label={t("accessRemove") + " · " + displayName}
                run={() => setDraft(grant(draft, username, null))}
              >
                <X />
              </Icon>
            ) : (
              <span className="role-pad" />
            )}
          </>
        )}
      </div>
    )
  }
  return (
    <Popup
      wide
      title={t("projectAccess")}
      close={close}
      submit={save}
      disabled={!modified || invalid || locked}
      button={t("accessSave")}
    >
      <div className="access-project">
        <div className="row">
          <Users size={17} />
          <h2 className="ellipsis" title={title}>
            {title}
          </h2>
        </div>
        <p>{t("accessHint")}</p>
      </div>
      {!!problem && (
        <div role="alert" className="row wrap spread">
          {failure(t, problem)}
          <Button size="sm" variant="secondary" onPress={refresh}>
            {t("accessReload")}
          </Button>
        </div>
      )}
      {stale && (
        <div tabIndex={-1} ref={prompt} role="alert" className="access-notice">
          {t("accessConflict")}
          <Button size="sm" variant="secondary" onPress={refresh}>
            <RefreshCw />
            {t("accessReload")}
          </Button>
        </div>
      )}
      {!draft && !problem && <Spinner aria-label={t("loading")} />}
      {draft && (
        <>
          {transferPending && (
            <div
              tabIndex={-1}
              ref={prompt}
              className="access-notice"
              role="group"
              aria-label={t("accessOwner")}
            >
              <strong>{target ? target.displayName + " · @" + target.username : t("accessClear")}</strong>
              <p>{t(target ? "accessHandoff" : "accessNoOwner")}</p>
              <div className="row wrap">
                <Button size="sm" variant="tertiary" onPress={() => confirm(undefined)}>
                  {t("cancel")}
                </Button>
                <Button
                  size="sm"
                  onPress={() => {
                    setDraft(transfer(draft, target?.username ?? null))
                    confirm(undefined)
                    search("")
                  }}
                >
                  {t(target ? "accessTransfer" : "accessClear")}
                </Button>
              </div>
            </div>
          )}
          {invalid && !transferPending && <p role="alert">{t("accessInvalid")}</p>}
          <div inert={locked} className="people-picker">
            <div
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault()
              }}
            >
              <Field label={t("accessFind")} value={query} change={search} />
            </div>
            <section>
              <div className="row spread">
                <h2>
                  {t("accessPeople")} <small>{members.length}</small>
                </h2>
                {base?.owner !== draft.owner && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onPress={() => {
                      setDraft(base)
                      search("")
                    }}
                  >
                    {t("accessReset")}
                  </Button>
                )}
              </div>
              {!owner && <small>{t("accessNoOwner")}</small>}
              <Windowed key={query} items={members} size={7} label={t("accessPeople")}>
                {person}
              </Windowed>
            </section>
            {!!available.length && (
              <section>
                <h2>
                  {t("accessDirectory")} <small>{available.length}</small>
                </h2>
                <Windowed key={query} items={available} size={6} label={t("accessDirectory")}>
                  {person}
                </Windowed>
              </section>
            )}
            {!matches.length && <p>{t("noResults")}</p>}
          </div>
        </>
      )}
    </Popup>
  )
}
