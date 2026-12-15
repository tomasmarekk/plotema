import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Disclosure, Form, Input, Label, Modal, Spinner, TextArea, TextField } from "@heroui/react"
import { ArrowDown, ArrowUpRight, CircleCheck, ListChecks, RotateCw, Users } from "lucide-react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { sceneLabel, type Project } from "./model"
import type { Frame } from "./PlayState"
import { valueLabel } from "./stateModel"
import { outcomes, testIndex, type StoryTest, type TestRoute } from "./storyTests"
import { Windowed } from "./Windowed"
import "./captureTest.css"

export type Capture = { project: Project; route: TestRoute; frame: Frame }
type Props = {
  capture: Capture
  current: Project
  flush: () => Promise<Project>
  savedTest?: (id: string) => void
  view: (id: string) => void
  close: () => void
}

// Save acknowledgements may advance the revision while the editor is open.
// Any change to the actual playable script requires a fresh capture.
function matches(a: Project, b: Project) {
  return (
    a.id === b.id && a.scenes === b.scenes && a.variables === b.variables && a.startSceneId === b.startSceneId
  )
}

function Summary({ project, route, frame }: Capture) {
  const t = useT()
  const index = useMemo(() => testIndex(project), [project])
  const first = index.scenes.get(frame.trail[0])!
  const last = index.scenes.get(frame.sceneId)!
  const values = Object.entries(route.initialValues)
  const outcome = frame.available.length ? "playing" : frame.blocked.length ? "blocked" : "ending"
  return (
    <section className="capture-summary">
      <div className="capture-start">
        <small>{t(route.start ? "qaManual" : "qaAuto")}</small>
        <strong title={first.scene.title} className="ellipsis">
          {sceneLabel(first.scene, first.index)} · {first.scene.title}
        </strong>
      </div>
      <ArrowDown size={14} />
      <div className="capture-finish">
        <small>
          {t("qaFinish")} · {t(outcomes[outcome])}
        </small>
        <strong title={last.scene.title} className="ellipsis">
          {sceneLabel(last.scene, last.index)} · {last.scene.title}
        </strong>
      </div>
      <Disclosure className="capture-record">
        <Disclosure.Heading>
          <Disclosure.Trigger type="button" aria-label={t("qaTrace")}>
            <Disclosure.Indicator />
            <span>
              {t("qaSteps")} · {route.path.length}
            </span>
            <span>
              {t("initial")} · {route.initial.length}
            </span>
            <span>
              {t("qaOverrides")} · {values.length}
            </span>
          </Disclosure.Trigger>
        </Disclosure.Heading>
        <Disclosure.Content>
          <Disclosure.Body>
            {!!route.initial.length && (
              <div>
                <b>{t("initial")}</b>
                <Windowed items={route.initial} label={t("initial")} size={8}>
                  {(id) => <code key={id}>{id}</code>}
                </Windowed>
              </div>
            )}
            {!!values.length && (
              <div>
                <b>{t("qaOverrides")}</b>
                <Windowed items={values} label={t("qaOverrides")} size={6}>
                  {([id, value]) => {
                    const v = index.variables.get(id)
                    return (
                      <div key={id}>
                        {v?.name ?? id} · {v ? valueLabel(v, value, t) : value}
                      </div>
                    )
                  }}
                </Windowed>
              </div>
            )}
            <div>
              <b>{t("qaTrace")}</b>
              <Windowed items={frame.trail} size={7} label={t("qaTrace")}>
                {(id, i) => {
                  const s = index.scenes.get(id)!
                  return (
                    <div key={i} className="capture-step">
                      <small>{sceneLabel(s.scene, s.index)}</small>
                      <span>
                        {s.scene.title}
                        {i > 0 && (
                          <small>{index.choices.get(route.path[i - 1])?.choice.label || t("continue")}</small>
                        )}
                      </span>
                    </div>
                  )
                }}
              </Windowed>
            </div>
          </Disclosure.Body>
        </Disclosure.Content>
      </Disclosure>
    </section>
  )
}

export function CaptureTest({ capture, current, flush, savedTest, view, close }: Props) {
  const t = useT()
  const { project, route } = capture
  const [name, rename] = useState(""),
    [notes, note] = useState("")
  const [baseline, setBaseline] = useState<Project>()
  const [problem, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const [busy, setBusy] = useState(false)
  const [saved, finish] = useState<StoryTest>()
  const saving = useRef(false)
  useEffect(() => {
    let live = true
    flush()
      .then((p) => {
        if (live) setBaseline(p)
      })
      .catch((error) => {
        if (live) fail(error)
      })
    return () => {
      live = false
    }
  }, [flush, attempt])

  const tooLarge = useMemo(() => {
    const encoder = new TextEncoder()
    return (
      route.path.length > 10_000 ||
      route.initial.length > 512 ||
      route.initial.some((flag) => encoder.encode(flag.trim()).length > 256)
    )
  }, [route])
  const title = name.trim()
  const count = [...title].length
  const length = [...notes].length
  const badName = !count || count > 120 || /\p{Cc}/u.test(name)
  const badNotes = length > 2000 || /\p{Cc}/u.test(notes.replace(/[\n\r\t]/g, ""))
  const conflict =
    (problem as Failure)?.code === "conflict" ||
    !matches(project, current) ||
    (!!baseline && (!matches(project, baseline) || current.revision > baseline.revision))
  const disabled = !baseline || conflict || tooLarge || badName || badNotes || busy
  async function submit() {
    if (disabled || saving.current || !baseline || saved) return
    saving.current = true
    setBusy(true)
    fail(undefined)
    try {
      const test = await call<StoryTest>("storyTestSave", {
        id: baseline.id,
        revision: baseline.revision,
        name: title,
        notes,
        route,
      })
      finish(test)
      savedTest?.(test.testId)
    } catch (error) {
      fail(error)
    } finally {
      saving.current = false
      setBusy(false)
    }
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy && ((!name && !notes) || !!saved)}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside">
        <Modal.Dialog className="capture-test" aria-busy={busy}>
          <Modal.Header>
            {saved ? <CircleCheck /> : <ListChecks />}
            <Modal.Heading>{t(saved ? "qaSaved" : "qaCapture")}</Modal.Heading>
            <small>{baseline ? t("revision") + " " + baseline.revision : !problem ? t("saving") : ""}</small>
          </Modal.Header>
          {saved ? (
            <>
              <Modal.Body>
                <strong dir="auto">{saved.name}</strong>
                <Summary {...capture} />
              </Modal.Body>
              <Modal.Footer>
                <Button size="sm" variant="tertiary" onPress={close}>
                  {t("continue")}
                </Button>
                <Button size="sm" onPress={() => view(saved.testId)}>
                  {t("qaView")}
                  <ArrowUpRight />
                </Button>
              </Modal.Footer>
            </>
          ) : (
            <Form
              className="dialog-form"
              onSubmit={(event) => {
                event.preventDefault()
                void submit()
              }}
            >
              <Modal.Body>
                <p>{t("qaCaptureHint")}</p>
                <TextField
                  fullWidth
                  autoFocus
                  value={name}
                  onChange={rename}
                  isInvalid={!!name && badName}
                  isDisabled={busy}
                >
                  <Label>
                    {t("qaName")}
                    <small aria-hidden="true">{count} / 120</small>
                  </Label>
                  <Input aria-label={t("qaName")} aria-required="true" autoComplete="off" />
                </TextField>
                {!!name && badName && <p role="alert">{t("qaNameHint")}</p>}
                <TextField fullWidth value={notes} onChange={note} isInvalid={badNotes} isDisabled={busy}>
                  <Label>
                    {t("qaNotes")}
                    <small aria-hidden="true">{length} / 2000</small>
                  </Label>
                  <TextArea rows={3} dir="auto" aria-label={t("qaNotes")} />
                </TextField>
                {badNotes && <p role="alert">{t("qaNotesHint")}</p>}
                <Summary {...capture} />
                <small className="capture-share">
                  <Users size={14} />
                  {t("qaShared")}
                </small>
                {conflict ? (
                  <p role="alert">{t("qaConflict")}</p>
                ) : tooLarge ? (
                  <p role="alert">{t("qaLimit")}</p>
                ) : (
                  !!problem && <p role="alert">{failure(t, problem)}</p>
                )}
              </Modal.Body>
              <Modal.Footer>
                <Button size="sm" variant="tertiary" isDisabled={busy} onPress={close}>
                  {t("cancel")}
                </Button>
                {!baseline && !!problem && !conflict ? (
                  <Button
                    size="sm"
                    onPress={() => {
                      fail(undefined)
                      retry((a) => a + 1)
                    }}
                  >
                    <RotateCw />
                    {t("retry")}
                  </Button>
                ) : (
                  <Button size="sm" type="submit" isDisabled={disabled}>
                    {busy && <Spinner size="sm" />}
                    {t("qaSave")}
                  </Button>
                )}
              </Modal.Footer>
            </Form>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
