import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { Button, Checkbox, Input, Label, Modal, Radio, RadioGroup, TextField } from "@heroui/react"
import { ArrowDownRight, ArrowUpRight, CircleAlert, ListChecks, LockKeyhole, Search, X } from "lucide-react"
import { useT } from "./i18n"
import { number, sceneLabel, type Beat, type Project, type Storyline } from "./model"
import { fold } from "./navigation"
import { circularSetups, payoffCount, payoffLimit, setPayoff, setupLimit, type Payoff } from "./payoffModel"
import { Icon } from "./ui"
import { Windowed } from "./Windowed"
import "./payoff-editor.css"

export function PayoffEditor({
  story,
  beat,
  project,
  save,
  close,
}: {
  story: Storyline
  beat: Beat
  project: Project
  save: (next: Storyline) => void
  close: () => void
}) {
  const t = useT()
  const [picked, setPicked] = useState(() => new Set(beat.payoff?.setups))
  const [mode, setMode] = useState<Payoff["mode"]>(beat.payoff?.mode ?? "all")
  const [required, setRequired] = useState(beat.payoff?.required ?? true)
  const [query, search] = useState("")
  const [only, filter] = useState(false)
  const prefix = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const limit = useMemo(() => !beat.payoff && payoffCount(project) >= payoffLimit, [beat, project])
  const unplaced = t("arcUnplaced")
  const { target, candidates } = useMemo(() => {
    const scenes = new Map(
      project.scenes.map((scene, i) => [scene.id, sceneLabel(scene, i) + " · " + scene.title]),
    )
    const blocked = circularSetups(story, beat.id)
    const index = story.beats.findIndex((b) => b.id === beat.id)
    const sceneFor = (b: Beat) => scenes.get(b.sceneId ?? "") ?? unplaced
    const candidates = story.beats.flatMap((b, i) =>
      b.id === beat.id
        ? []
        : [
            {
              beat: b,
              order: number(i),
              scene: sceneFor(b),
              cycle: blocked.has(b.id),
              later: !!beat.sceneId && beat.sceneId === b.sceneId && i > index,
              terms: fold([number(i), b.title, b.description, b.id].join(" ")),
            },
          ],
    )
    return { target: { order: number(index), scene: sceneFor(beat) }, candidates }
  }, [story, beat, project.scenes, unplaced])
  const matches = useMemo(() => {
    const q = fold(query)
    const sceneMatches = new Map<string, boolean>()
    return candidates.filter(({ beat, terms, scene }) => {
      if (only && !picked.has(beat.id)) return false
      if (!q || terms.includes(q)) return true
      if (!sceneMatches.has(scene)) sceneMatches.set(scene, fold(scene).includes(q))
      return sceneMatches.get(scene)
    })
  }, [candidates, picked, only, query])
  const full = picked.size >= setupLimit
  const original = beat.payoff
  const unchanged =
    original &&
    original.required === required &&
    original.mode === mode &&
    original.setups.length === picked.size &&
    original.setups.every((id) => picked.has(id))
  const ready = !limit && picked.size > 0 && !unchanged
  function choose(id: string, value: boolean) {
    const next = new Set(picked)
    if (value) {
      if (full || limit) return
      next.add(id)
    } else {
      next.delete(id)
      if (only) inputRef.current?.focus()
    }
    if (!next.size) filter(false)
    setPicked(next)
  }
  function submit(remove = false) {
    const next = setPayoff(
      project,
      story,
      beat.id,
      remove ? undefined : { setups: [...picked], mode, required },
    )
    if (next) save(next)
  }
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing || e.defaultPrevented) return
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault()
      if (ready) submit()
      return
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return
    const input = e.target
    if (!(input instanceof HTMLInputElement) || !list.current) return
    if (input !== inputRef.current && !list.current.contains(input)) return
    const options = [...list.current.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:enabled')]
    const index = options.indexOf(input)
    if (e.key === "ArrowUp" && index === 0) {
      e.preventDefault()
      inputRef.current?.focus()
      return
    }
    const option =
      e.key === "ArrowDown" ? options[index + 1] : options[index < 0 ? options.length - 1 : index - 1]
    if (option) {
      e.preventDefault()
      option.focus()
      option.closest(".pe-row")?.scrollIntoView({ block: "nearest" })
    }
  }
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="pe-shell">
        <Modal.Dialog className="pe-editor" aria-label={t("peTitle")}>
          <div className="pe-head">
            <Modal.Heading>{t("peTitle")}</Modal.Heading>
            <span className="pe-story" title={story.title}>
              <i style={{ backgroundColor: story.color }} />
              <span dir="auto">{story.title}</span>
            </span>
            <Icon label={t("close")} run={close}>
              <X />
            </Icon>
          </div>
          <div className="pe-body" onKeyDownCapture={keys}>
            <div className="pe-target">
              <div className="pe-caption">
                <ArrowDownRight />
                {t("pePayoff")} · {target.order}
              </div>
              <strong title={beat.title} dir="auto">
                {beat.title}
              </strong>
              <small title={target.scene} dir="auto">
                {target.scene}
              </small>
            </div>
            <div className="pe-options">
              <RadioGroup
                className="pe-modes"
                aria-label={t("peSetups")}
                value={mode}
                onChange={(v) => setMode(v === "any" ? "any" : "all")}
                isDisabled={limit}
              >
                {(["all", "any"] as const).map((value) => (
                  <Radio key={value} value={value}>
                    <Radio.Content>
                      <Radio.Control>
                        <Radio.Indicator />
                      </Radio.Control>
                      <Label>{t(value === "all" ? "peAll" : "peAny")}</Label>
                    </Radio.Content>
                  </Radio>
                ))}
              </RadioGroup>
              <Checkbox
                isSelected={required}
                onChange={setRequired}
                isDisabled={limit}
                aria-describedby={prefix}
              >
                <Checkbox.Content>
                  <Checkbox.Control>
                    <Checkbox.Indicator />
                  </Checkbox.Control>
                  <Label>{t("peRequire")}</Label>
                </Checkbox.Content>
              </Checkbox>
              <p id={prefix}>{t("peRequireHint")}</p>
            </div>
            <div className="pe-candidates">
              <div className="pe-filter">
                <div className="pe-caption">
                  <ArrowUpRight />
                  {t("peSetups")}
                  <span aria-live="polite">
                    {picked.size} / {setupLimit}
                  </span>
                </div>
                <Button
                  size="sm"
                  variant={only ? "secondary" : "ghost"}
                  aria-pressed={only}
                  onPress={() => {
                    filter(!only)
                    search("")
                  }}
                  isDisabled={!picked.size}
                >
                  <ListChecks />
                  {t("peSelected")}
                </Button>
              </div>
              <TextField
                fullWidth
                aria-label={t("peFind")}
                value={query}
                onChange={search}
                className="pe-search"
              >
                <Search aria-hidden />
                <Input ref={inputRef} autoFocus placeholder={t("peFind")} />
                {query && (
                  <Icon
                    label={t("clear")}
                    run={() => {
                      search("")
                      inputRef.current?.focus()
                    }}
                  >
                    <X />
                  </Icon>
                )}
              </TextField>
              <div className="pe-list" ref={list} role="group" aria-label={t("arcBeats")}>
                {!matches.length && <p>{t(candidates.length ? "noResults" : "peEmpty")}</p>}
                <Windowed items={matches} size={24} label={t("arcBeats")} key={String(only) + query}>
                  {({ beat: b, order, scene, later, cycle }) => (
                    <Checkbox
                      key={b.id}
                      className="pe-row"
                      aria-label={b.title}
                      aria-describedby={prefix + order}
                      isSelected={picked.has(b.id)}
                      isDisabled={limit || cycle || (full && !picked.has(b.id))}
                      onChange={(value) => choose(b.id, value)}
                    >
                      <Checkbox.Content>
                        <Checkbox.Control>
                          <Checkbox.Indicator />
                        </Checkbox.Control>
                        <Label>
                          <span className="pe-order">{order}</span>
                          <span className="pe-copy">
                            <strong dir="auto" title={b.title}>
                              {b.title}
                            </strong>
                            <span id={prefix + order} className="pe-detail">
                              <small dir="auto" title={scene}>
                                {scene}
                              </small>
                              {cycle ? (
                                <small className="pe-reason">
                                  <LockKeyhole />
                                  {t("peCycle")}
                                </small>
                              ) : (
                                later && (
                                  <small className="pe-reason">
                                    <CircleAlert />
                                    {t("peLater")}
                                  </small>
                                )
                              )}
                            </span>
                          </span>
                        </Label>
                      </Checkbox.Content>
                    </Checkbox>
                  )}
                </Windowed>
              </div>
              <p role="status">{t(limit ? "peLimit" : full ? "peFull" : "peOrder")}</p>
            </div>
          </div>
          <div className="pe-footer">
            {original && (
              <Button size="sm" className="pe-remove" variant="ghost" onPress={() => submit(true)}>
                {t("peRemove")}
              </Button>
            )}
            <Button size="sm" variant="secondary" onPress={close}>
              {t("cancel")}
            </Button>
            <Button size="sm" isDisabled={!ready} onPress={() => submit()}>
              {t("save")}
            </Button>
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
