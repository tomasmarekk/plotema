import { Button, Tabs } from "@heroui/react"
import { useMemo, useState } from "react"
import { AudioLines, ChevronRight, Mic, SlidersHorizontal, Square, Volume2, X } from "lucide-react"
import { type Key, useT } from "./i18n"
import { type Scene, sceneLabel, number } from "./model"
import { type ReaderControls } from "./useTableRead"
import { narration } from "./tableRead"
import { subtitleLocales, formatClock } from "./timing"
import { Portrait } from "./CastPortrait"
import { Toggle } from "./CutFields"
import { Icon, Picker } from "./ui"
import { WorldSearch } from "./WorldLinks"
import { Windowed } from "./Windowed"

type ReaderProps = { r: ReaderControls; order: Scene[]; visits: boolean; start: number; collapse: () => void }
const elements: Record<keyof typeof narration, Key> = {
  headings: "heading",
  action: "action",
  directions: "parenthetical",
  transitions: "transition",
}
function Voice({ r, id, label }: { r: ReaderControls; id: string; label: string }) {
  const t = useT()
  const key = r.casting.get(id) ?? (id === "*" ? "-" : "+")
  const options: Record<string, string> = {}
  if (id !== "*") options["+"] = t("trDefault")
  options["-"] = t("trSilent")
  for (const [id, v] of r.voices) options[id] = v.name + " · " + v.lang
  if (!options[key]) options[key] = t("trUnavailable")
  return (
    <div className="row tr-voice">
      <Picker label={label} options={options} value={key} change={(v) => r.choose(id, v)} />
      {id !== "*" && (
        <Icon
          label={t("trAudition") + " · " + label}
          disabled={!r.voices.has(r.selected(id))}
          run={() => r.preview(id)}
        >
          {r.audition === id ? <Square /> : <Volume2 />}
        </Icon>
      )}
    </div>
  )
}

function Actors({ r, collapse }: Pick<ReaderProps, "r" | "collapse">) {
  const t = useT()
  const [query, search] = useState("")
  const roles = useMemo(() => {
    const q = query.toLocaleLowerCase().trim()
    return Array.from(r.index?.lines ?? []).flatMap(([id, lines]) => {
      const actor = r.cast.get(id)
      return actor && actor.name.toLocaleLowerCase().includes(q) ? [{ actor, lines }] : []
    })
  }, [r.index, r.cast, query])
  return (
    <>
      {(!!r.voices.size || r.casting.size > 0) && <Voice r={r} id="" label={t("trNarrator")} />}
      <WorldSearch label={t("castSearch")} value={query} update={search} />
      {!roles.length && <p>{t(query ? "noResults" : "noCast")}</p>}
      <Windowed key={query} items={roles} label={t("characters")} size={10}>
        {({ actor, lines }) => {
          const mine = r.mine === actor.id
          return (
            <div key={actor.id} className="tr-actor" data-mine={mine}>
              <div className="row">
                <Portrait character={actor} assets={r.assets} />
                <div className="tr-who">
                  <strong className="ellipsis" title={actor.name}>
                    {actor.name}
                  </strong>
                  <small>
                    {t("lines")} · {lines}
                  </small>
                </div>
                <Button
                  size="sm"
                  isIconOnly
                  variant={mine ? "primary" : "ghost"}
                  aria-label={t("trMine") + " · " + actor.name}
                  aria-pressed={mine}
                  onPress={() => {
                    r.setRole(mine ? "" : actor.id)
                    if (!mine) collapse()
                  }}
                >
                  <Mic />
                </Button>
              </div>
              {(!!r.voices.size || r.casting.has(actor.id)) && (
                <Voice r={r} id={actor.id} label={actor.name} />
              )}
            </div>
          )
        }}
      </Windowed>
    </>
  )
}

function Scenes({ r, order, visits, start, collapse }: ReaderProps) {
  const t = useT()
  const [query, search] = useState("")
  const rows = useMemo(() => {
    const q = query.toLocaleLowerCase().trim()
    if (!r.plan) return []
    return r.plan.visits
      .map((v) => ({
        ...v,
        title: order[v.index].title,
        label: visits ? number(v.index) : sceneLabel(order[v.index], v.index + start),
      }))
      .filter(
        (row) =>
          !q ||
          (row.title + " " + row.label + " " + order[row.index].heading).toLocaleLowerCase().includes(q),
      )
  }, [r.plan, order, visits, start, query])
  const active = r.part?.index
  return (
    <>
      <WorldSearch label={t("filterScenes")} value={query} update={search} />
      {!rows.length && <p>{t("noResults")}</p>}
      <div className="tr-list">
        <Windowed key={query} items={rows} label={t("scenes")} size={30} initialIndex={r.part?.visit}>
          {(row) => (
            <Button
              key={row.index}
              variant="ghost"
              size="sm"
              aria-current={row.index === active ? "location" : undefined}
              onPress={() => {
                r.move(row.first)
                collapse()
              }}
            >
              <span>{row.label}</span>
              <strong className="ellipsis">{row.title}</strong>
              <span>{formatClock(r.plan!.pages[row.page].ms).split(".")[0]}</span>
            </Button>
          )}
        </Windowed>
      </div>
    </>
  )
}

export type Panel = "playback" | "trVoices" | "scenes"
export function ReadSetup({
  tab,
  switchTo,
  close,
  ...props
}: ReaderProps & { tab: Panel; switchTo: (tab: Panel) => void; close: () => void }) {
  const { r, order } = props
  const t = useT()
  const languages = useMemo(() => r.languages ?? subtitleLocales([...new Set(order.filter((s) => !s.omitted))]), [order, r.languages])
  const mine = r.cast.get(r.mine)
  return (
    <aside className="tr-setup" aria-label={t("trInfo")}>
      <div className="row tr-side-head">
        <Tabs selectedKey={tab} onSelectionChange={(k) => switchTo(k as Panel)}>
          <Tabs.ListContainer>
            <Tabs.List aria-label={t("trTitle")}>
              {(["playback", "trVoices", "scenes"] as const).map((key) => (
                <Tabs.Tab id={key} key={key}>
                  {t(key)}
                  <Tabs.Indicator />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
        <Icon label={t("close")} run={close}>
          <X />
        </Icon>
      </div>
      <div className="tr-content" key={tab}>
        {tab === "scenes" ? (
          <Scenes {...props} />
        ) : (
          <>
            <div className="row tr-cap">
              <Mic size={15} />
              {t("trMine")}
            </div>
            <div className="row tr-selector">
              <Button
                variant="secondary"
                size="sm"
                onPress={() => {
                  switchTo("trVoices")
                  requestAnimationFrame(() =>
                    document.querySelector<HTMLInputElement>(".tr-content .world-search input")?.focus(),
                  )
                }}
              >
                {mine && <Portrait character={mine} assets={r.assets} />}
                <span className="ellipsis">{mine?.name ?? t("keWho")}</span>
                <ChevronRight />
              </Button>
              {mine && (
                <Icon label={t("trListen")} run={() => r.setRole("")}>
                  <X />
                </Icon>
              )}
            </div>
            {mine && (
              <>
                <Toggle
                  label={t("trHide")}
                  checked={r.hidden}
                  set={(value) => {
                    r.hide(value)
                    r.reveal(false)
                  }}
                />
                <p>{t("trWait")}</p>
              </>
            )}
            <div className="row tr-cap">
              <AudioLines size={15} />
              {t("trVoices")}
            </div>
            {(r.voices.size > 0 || r.casting.has("*")) && <Voice r={r} id="*" label={t("trDefault")} />}
            <p>{t(r.voices.size ? "trLocal" : "trNone")}</p>
            {!!r.index?.clips && (
              <Toggle
                label={t("trUseClips") + "\u00a0·\u00a0" + r.index.clips}
                checked={r.clips}
                set={(v) => {
                  r.pause()
                  r.listen(v)
                }}
              />
            )}
            {!!r.index?.clips && r.options.locale && r.clips && <p>{t("trDub")}</p>}
            {tab === "trVoices" ? (
              <Actors r={r} collapse={props.collapse} />
            ) : (
              <>
                <div className="row tr-cap">
                  <SlidersHorizontal size={15} />
                  {t("playback")}
                </div>
                {languages.length > 0 && (
                  <Picker
                    label={t("wlLanguage")}
                    options={{ "+": t("wlOriginal"), ...Object.fromEntries(languages.map((l) => [l, l])) }}
                    value={r.options.locale || "+"}
                    change={(v) => r.configure({ locale: v === "+" ? "" : v })}
                  />
                )}
                {!!r.plan?.missing && (
                  <p className="tr-warning" role="status">
                    {t("trMissing")} · {r.plan.missing}
                  </p>
                )}
                <Toggle
                  label={t("trHold")}
                  checked={r.hold}
                  set={(v) => {
                    r.wait(v)
                    if (v) r.repeat(false)
                  }}
                />
                <Toggle
                  label={t("tmLoop")}
                  checked={r.loop}
                  set={(v) => {
                    r.repeat(v)
                    if (v) r.wait(false)
                  }}
                />
                <div className="row tr-cap">{t("trNarrator")}</div>
                {(Object.keys(elements) as (keyof typeof elements)[]).map((k) => (
                  <Toggle
                    key={k}
                    label={t(elements[k])}
                    checked={r.options[k]}
                    set={(v) => r.configure({ [k]: v })}
                  />
                ))}
              </>
            )}
          </>
        )}
      </div>
    </aside>
  )
}
