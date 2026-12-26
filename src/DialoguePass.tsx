import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type CSSProperties,
} from "react"
import { Button, Modal, Spinner, Tabs } from "@heroui/react"
import {
  ArrowRight,
  ArrowLeft,
  Repeat2,
  Check,
  ChevronDown,
  CircleAlert,
  Download,
  FileText,
  Filter,
  FlaskConical,
  MessageSquareQuote,
  RotateCcw,
  Settings2,
  X,
} from "lucide-react"
import { call, download } from "./api"
import { useT, failure } from "./i18n"
import { groupIndex, outlineTree } from "./outline"
import { usePresence } from "./PresenceDesk"
import { initialRange, presenceScope } from "./presenceModel"
import { ScopeDialog } from "./PresenceForms"
import { CardSelect } from "./CardForms"
import { Portrait } from "./CastPortrait"
import { reasons } from "./storyTests"
import { Icon, Menu, Popup } from "./ui"
import { DialogueEchoes, initialEchoes } from "./DialogueEchoes"
import { Phrases, usePatterns } from "./DialoguePatterns"
import { PassLines, Exchange } from "./PassLines"
import { PassReview } from "./PassReview"
import {
  editLine,
  editIssue,
  initialPattern,
  passLines,
  passRequest,
  passText,
  visibleLines,
  type ApplyPass,
  type Drafts,
  type PassLine,
  type Pattern,
} from "./dialoguePassModel"
import type { Asset, Project } from "./model"
import type { UnsentEdits } from "./sceneDraft"
import "./dialogue-pass.css"

type Props = {
  project: Project
  initial: string
  lineId: string
  assets: Map<string, Asset>
  unsentEdits?: UnsentEdits
  guard: RefObject<((finish: () => void) => boolean) | null>
  flush: () => Promise<Project>
  apply: ApplyPass
  undo: () => void
  close: () => void
  go: (id: string, block: string) => void
}
type Choice = { id: string; peer: string; listener: string }
function Speakers({
  current,
  project,
  save,
  close,
  locked,
}: {
  current: Choice
  project: Project
  save: (v: Choice) => void
  close: () => void
  locked: boolean
}) {
  const t = useT(),
    [value, set] = useState(current)
  const cast = project.characters
  return (
    <Popup title={t("vpLabel")} close={close} submit={() => save(value)} button={t("save")}>
      {locked ? (
        <>
          <strong dir="auto">{cast.find((c) => c.id === value.id)?.name}</strong>
          <small>{t("vpSwitch")}</small>
        </>
      ) : (
        <CardSelect
          label={t("character")}
          rows={cast}
          value={value.id}
          choose={(id) => set({ ...value, id, peer: value.peer === id ? "" : value.peer })}
        />
      )}
      <CardSelect
        label={t("vpAgainst")}
        rows={cast.filter((c) => c.id !== value.id)}
        value={value.peer}
        empty={t("vpOther")}
        choose={(peer) => set({ ...value, peer })}
      />
      <CardSelect
        label={t("vpListen")}
        rows={cast}
        value={value.listener}
        empty={t("knAll")}
        choose={(listener) => set({ ...value, listener })}
      />
    </Popup>
  )
}
const panels = ["vpPatterns", "lines", "vpContext"] as const
type Panel = (typeof panels)[number]

export default function DialoguePass({
  project,
  initial,
  lineId,
  guard,
  assets,
  unsentEdits,
  flush,
  apply,
  undo,
  go,
  close,
}: Props) {
  const t = useT()
  const [source] = useState(project)
  const cast = useMemo(() => new Map(source.characters.map((c) => [c.id, c])), [source])
  const [choice, choose] = useState<Choice>({
    id: cast.has(initial) ? initial : source.characters[0].id,
    peer: "",
    listener: "",
  })
  const person = cast.get(choice.id)!
  const peer = cast.get(choice.peer)
  const [dialog, open] = useState<"scope" | "roles" | "voice">()
  const [range, limit] = useState(initialRange)
  const [nearby, repeats] = useState(false)
  const [options, configure] = useState(initialEchoes)
  const [pattern, setPattern] = useState(initialPattern)
  const [query, search] = useState("")
  const [selected, focus] = useState(lineId)
  const [edited, only] = useState(false)
  const [panel, switchTo] = useState<Panel>("lines")
  const [drafts, setDrafts] = useState<Drafts>(() => new Map())
  const [preview, review] = useState<Project>()
  const [saved, finish] = useState<Project>()
  const [leave, confirmLeave] = useState<() => void>()
  const [issue, warn] = useState("")
  const pending = useRef(false)
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0
  }, [preview, saved])
  const [busy, working] = useState(false)
  const dirty = !saved && drafts.size > 0
  useLayoutEffect(() => {
    if (!dirty || !unsentEdits) return
    const { id, revision } = source
    const draft = () => JSON.stringify({ id, revision, ...passRequest(person.id, drafts) }, null, 2)
    unsentEdits.current = draft
    return () => {
      if (unsentEdits.current === draft) unsentEdits.current = undefined
    }
  }, [dirty, unsentEdits, source, person.id, drafts])
  const stale = source !== project && !saved
  const { suite, test, testId, pick, data, error, refresh } = usePresence(source, flush)
  const groups = useMemo(() => groupIndex(outlineTree(source)), [source])
  const scope = useMemo(
    () => data && presenceScope(source, data, range, groups),
    [source, data, range, groups],
  )
  const lines = useMemo(
    () => (scope ? passLines(scope, cast, person.id, choice.peer, choice.listener) : { mine: [], all: [] }),
    [scope, cast, choice, person],
  )
  const request = useMemo(
    () =>
      scope
        ? {
            id: source.id,
            revision: source.revision,
            characterId: person.id,
            compareId: choice.peer,
            listenerId: choice.listener,
            sceneIds: scope.distinct.map((v) => v.scene.id),
            ...pattern,
          }
        : undefined,
    [choice, source, person, scope, pattern],
  )
  const { data: result, counts, hits, error: patternError } = usePatterns(nearby ? undefined : request)
  const matching = useMemo(() => visibleLines(lines, query, hits), [lines, query, hits])
  const rows = useMemo(
    () => (edited ? Array.from(drafts.values(), (d) => d.line) : matching),
    [drafts, edited, matching],
  )
  const position = Math.max(
    0,
    rows.findIndex((row) => row.block.id === selected),
  )
  const row = rows[position]
  const allVisible = useMemo(() => {
    if (!drafts.size || edited) return true
    let visible = 0
    for (const row of matching) if (drafts.has(row.block.id)) visible++
    return visible === drafts.size
  }, [drafts, edited, matching])
  const problem = editIssue(drafts)
  const message = stale ? t("findChanged") : issue || (problem && t(problem))
  const labels = [
    range.group && groups.find((g) => g.group.id === range.group)?.group.title,
    range.story && source.storylines?.find((s) => s.id === range.story)?.title,
    range.omitted !== !!testId && t("cbOmitted") + " · " + t(range.omitted ? "onValue" : "offValue"),
    choice.listener && t("vpListen") + " · " + cast.get(choice.listener)?.name,
  ].filter(Boolean)
  const dismiss = () => open(undefined)

  function protect(next: () => void) {
    if (pending.current) return true
    if (!dirty) return false
    confirmLeave(() => next)
    return true
  }
  useEffect(() => {
    guard.current = protect
    return () => {
      guard.current = null
    }
  })
  useEffect(() => {
    if (!dirty && !busy) return
    const prevent = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener("beforeunload", prevent)
    return () => window.removeEventListener("beforeunload", prevent)
  }, [dirty, busy])
  function exit(next = close) {
    if (!protect(next)) next()
  }
  async function run(task: () => Promise<void>) {
    if (pending.current || saved) return
    pending.current = true
    warn("")
    working(true)
    try {
      await task()
    } catch (e) {
      warn(failure(t, e))
    } finally {
      pending.current = false
      working(false)
    }
  }
  function changePattern(value: Partial<Pattern>) {
    setPattern({ ...pattern, phrase: undefined, offset: 0, ...value })
    only(false)
  }
  function clear() {
    changePattern({ query: "" })
    search("")
    focus("")
    switchTo("lines")
  }
  function select(line: PassLine, edit: boolean) {
    focus(line.block.id)
    if (edit) switchTo("vpContext")
  }
  function update(line: PassLine, text: string) {
    const next = editLine(drafts, line, text)
    if (!next.size) only(false)
    setDrafts(next)
    warn("")
  }
  const filters = () => {
    limit(initialRange)
    pick("")
    choose({ ...choice, listener: "" })
    clear()
  }
  const controls = (
    <>
      <Menu
        label={t("cpOrder")}
        style="vp-order"
        items={[
          { id: "+", label: t("scriptOrder"), icon: <FileText /> },
          ...suite.map((s) => ({ id: s.testId, label: s.name, icon: <FlaskConical /> })),
        ]}
        select={(id) => {
          const chosen = id === "+" ? "" : id
          pick(chosen)
          limit({ ...range, omitted: !!chosen })
          clear()
        }}
      >
        {testId ? <FlaskConical /> : <FileText />}
        <span className="ellipsis">{test?.name || (testId ? t("removed") : t("scriptOrder"))}</span>
        <ChevronDown />
      </Menu>
      <Icon label={t("filterScenes")} run={() => open("scope")}>
        <Filter />
      </Icon>
      <Icon label={t("vpLabel")} run={() => open("roles")}>
        <Settings2 />
      </Icon>
    </>
  )

  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(v) => {
        if (!v) exit()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="vp-shell">
        <Modal.Dialog
          aria-label={t("vpTitle")}
          className="vp-desk"
          style={{ "--vp-color": person.color } as CSSProperties}
        >
          <Modal.Header>
            <MessageSquareQuote />
            <Modal.Heading className="ellipsis">{t("vpTitle")}</Modal.Heading>
            <span className="spacer" />
            <small>
              {t("revision")} #{saved?.revision ?? source.revision}
            </small>
            <Icon label={t("close")} disabled={busy} run={() => exit()}>
              <X />
            </Icon>
          </Modal.Header>
          <Modal.Body ref={body} aria-busy={busy}>
            {message && (
              <div role="alert" className="vp-warning">
                <CircleAlert />
                {message}
              </div>
            )}
            {preview ? (
              <PassReview
                source={source}
                preview={preview}
                drafts={drafts}
                busy={busy}
                saved={!!saved}
                disabled={saved ? project !== saved : stale}
                close={close}
                undo={() => {
                  undo()
                  close()
                }}
                back={() => {
                  review(undefined)
                  warn("")
                }}
                confirm={() =>
                  void run(async () => finish(await apply(source.revision, passRequest(person.id, drafts))))
                }
              />
            ) : (
              <>
                <div className="vp-toolbar">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="vp-person"
                    aria-label={t("speaker")}
                    onPress={() => open("roles")}
                  >
                    <Portrait character={person} assets={assets} />
                    <b className="ellipsis" dir="auto">
                      {person.name}
                    </b>
                    <ChevronDown />
                  </Button>
                  <div className="vp-tally">
                    <small>
                      {t("lines")} <b>{lines.mine.length}</b>
                    </small>
                    {counts && (
                      <small>
                        {t("words")} <b>{counts.main.words}</b>
                      </small>
                    )}
                  </div>
                  {(person.profile?.voice || person.profile?.pronunciation) && (
                    <Button variant="tertiary" size="sm" onPress={() => open("voice")}>
                      {t("vpVoice")}
                    </Button>
                  )}
                  <Button
                    className="eh-toggle"
                    size="sm"
                    variant={nearby ? "secondary" : "tertiary"}
                    onPress={() => repeats(!nearby)}
                  >
                    {nearby ? <ArrowLeft /> : <Repeat2 />}
                    <span className="ellipsis">{t(nearby ? "ehBack" : "ehTitle")}</span>
                  </Button>
                  <span className="spacer" />
                  {controls}
                </div>
                {!!labels.length && (
                  <div className="vp-tags">
                    <small className="ellipsis" title={labels.join(" · ")}>
                      {labels.join(" · ")}
                    </small>
                    <Icon label={t("findReset")} run={filters}>
                      <X />
                    </Icon>
                  </div>
                )}
                {error ? (
                  <div className="vp-warning" role="alert">
                    {failure(t, error)}
                    <Button size="sm" variant="ghost" onPress={refresh}>
                      {t("cpRecheck")}
                    </Button>
                  </div>
                ) : null}
                {data?.result && !data.result.passed && (
                  <div className="vp-warning" role="status">
                    <CircleAlert />
                    {t("cpDiverged")}
                    {data.result.first && (
                      <span>
                        {t("qaStep")} {data.result.first.at} · {t(reasons[data.result.first.code])}
                      </span>
                    )}
                  </div>
                )}
                {nearby ? (
                  request ? (
                    <DialogueEchoes
                      key={JSON.stringify([choice, range, test?.testId, test?.version])}
                      source={source}
                      lines={lines.all}
                      sceneIds={request.sceneIds}
                      includeOmitted={range.omitted}
                      mine={person.id}
                      peer={choice.peer}
                      listener={choice.listener}
                      test={test}
                      options={options}
                      configure={configure}
                      cast={cast}
                      assets={assets}
                      drafts={drafts}
                      update={update}
                      refresh={refresh}
                      go={(line) => exit(() => go(line.scene.id, line.block.id))}
                    />
                  ) : (
                    !error && (
                      <div className="eh-empty">
                        <Spinner size="sm" aria-label={t("loading")} />
                      </div>
                    )
                  )
                ) : (
                  <>
                    <Tabs
                      className="vp-tabs"
                      selectedKey={panel}
                      onSelectionChange={(key) => switchTo(key as Panel)}
                    >
                      <Tabs.ListContainer>
                        <Tabs.List aria-label={t("vpTitle")}>
                          {panels.map((id) => (
                            <Tabs.Tab id={id} key={id}>
                              <span className="ellipsis">{t(id)}</span>
                              <Tabs.Indicator />
                            </Tabs.Tab>
                          ))}
                        </Tabs.List>
                      </Tabs.ListContainer>
                    </Tabs>
                    <div className="vp-work" data-panel={panel} inert={busy}>
                      <Phrases
                        pattern={pattern}
                        change={changePattern}
                        result={counts}
                        error={patternError || error}
                        speaker={person.name}
                        peer={peer?.name ?? t("vpOthers")}
                        select={(phrase) => {
                          changePattern({ phrase, offset: pattern.offset })
                          focus("")
                          search("")
                          switchTo("lines")
                        }}
                      />
                      <PassLines
                        rows={rows}
                        mine={person.id}
                        drafts={drafts}
                        hits={hits}
                        loading={
                          !edited &&
                          ((!data && !error) || (!!pattern.phrase && !result && !patternError && !error))
                        }
                        phrase={pattern.phrase}
                        position={position}
                        query={query}
                        search={search}
                        select={select}
                        clear={() => changePattern({ offset: pattern.offset })}
                        edited={edited}
                        edits={() => only(!edited)}
                      />
                      {row ? (
                        <Exchange
                          row={row}
                          mine={person.id === row.block.speaker}
                          cast={cast}
                          assets={assets}
                          drafts={drafts}
                          update={update}
                          position={position}
                          total={rows.length}
                          next={(i) => select(rows[i], true)}
                          go={() => exit(() => go(row.scene.id, row.block.id))}
                        />
                      ) : (
                        <section className="vp-exchange vp-pane">
                          <p className="vp-message">{t("noResults")}</p>
                        </section>
                      )}
                    </div>
                  </>
                )}
                <div className={nearby && !dirty ? "vp-footer eh-inactive" : "vp-footer"}>
                  {dirty ? (
                    <>
                      <Button
                        variant="secondary"
                        size="sm"
                        onPress={() => {
                          repeats(false)
                          only(true)
                          switchTo("lines")
                        }}
                      >
                        <Check />
                        {t("vpChanges")} · {drafts.size}
                      </Button>
                      {!nearby && !allVisible && <small className="vp-hidden">{t("vpAttention")}</small>}
                      <Icon
                        label={t("vpDrafts")}
                        disabled={busy}
                        run={() =>
                          void run(async () => {
                            await download(
                              source.title + " - " + person.name,
                              "txt",
                              passText(source, drafts),
                            )
                          })
                        }
                      >
                        <Download />
                      </Icon>
                      <span className="spacer" />
                      <Icon
                        label={t("recDrop")}
                        disabled={busy}
                        run={() =>
                          exit(() => {
                            setDrafts(new Map())
                            only(false)
                            warn("")
                          })
                        }
                      >
                        <RotateCcw />
                      </Icon>
                    </>
                  ) : (
                    <small>{t(nearby ? (test ? "ehHelp" : "ehRoute") : "vpHint")}</small>
                  )}
                  {busy && <Spinner size="sm" aria-label={t("loading")} />}
                  <Button
                    size="sm"
                    isDisabled={busy || !dirty || stale || !!problem}
                    onPress={() =>
                      void run(async () => {
                        const next = await call<Project>("dialoguePassPreview", {
                          id: source.id,
                          revision: source.revision,
                          ...passRequest(person.id, drafts),
                        })
                        review(next)
                      })
                    }
                  >
                    {t("vpReview")}
                    <ArrowRight />
                  </Button>
                </div>
              </>
            )}
          </Modal.Body>
          {dialog === "roles" && (
            <Speakers
              current={choice}
              locked={dirty}
              project={source}
              close={dismiss}
              save={(value) => {
                choose(value)
                clear()
                dismiss()
              }}
            />
          )}
          {dialog === "scope" && (
            <ScopeDialog
              project={source}
              groups={groups}
              range={range}
              close={dismiss}
              select={(next) => {
                limit(next)
                clear()
                dismiss()
              }}
            />
          )}
          {dialog === "voice" && (
            <Popup title={t("vpVoice") + " · " + person.name} close={dismiss}>
              <div className="vp-notes">
                {person.profile?.pronunciation && (
                  <>
                    <small>{t("castPronunciation")}</small>
                    <p dir="auto">{person.profile.pronunciation}</p>
                  </>
                )}
                {person.profile?.voice && <p dir="auto">{person.profile.voice}</p>}
              </div>
            </Popup>
          )}
          {leave && (
            <Popup
              title={t("unsaved")}
              close={() => confirmLeave(undefined)}
              button={t("recDrop")}
              danger
              submit={() => {
                confirmLeave(undefined)
                leave()
              }}
            >
              <p>{t("vpDiscard")}</p>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
