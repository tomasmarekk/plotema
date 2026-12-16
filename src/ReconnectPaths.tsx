import { Button, Modal, Spinner } from "@heroui/react"
import { CheckCircle2, Download, Milestone, Play, Plus, TriangleAlert, X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { call } from "./api"
import { useT, failure } from "./i18n"
import { sceneLabel } from "./model"
import { extendVisits, type Proposal } from "./reconnect"
import {
  differenceText,
  outcomes,
  reasons,
  versionOf,
  type Run,
  type StoryTest,
  type TestIndex,
  type TestPlay,
} from "./storyTests"
import { Icon, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import "./reconnect.css"

type Props = {
  playing: boolean
  items: StoryTest[]
  reference: { id: string; revision: number }
  index: TestIndex
  close: () => void
  complete: (items: StoryTest[], results: Run) => void
  exportSuite: (items: StoryTest[]) => Promise<void>
  play: (route: TestPlay) => void
  inspect: (item: StoryTest) => void
}

type Row = { test: StoryTest; plan: Proposal }

function RouteReview({
  row,
  index,
  inspect,
  play,
  reference,
}: Pick<Props, "index" | "inspect" | "play" | "reference"> & { row: Row }) {
  const t = useT()
  const { test, plan } = row
  const proposed = useMemo(() => extendVisits(test, plan, index), [test, plan, index])
  const { visits } = proposed
  const d = plan.result.first
  const diff = d && differenceText(d, index, t)
  const focus = d?.at ?? visits.findIndex((v) => v.inserted)
  const moved = plan.links?.length || 0
  return (
    <section className="qr-detail">
      <div className="qr-title">
        <small>
          {t(test.sourceRevision ? "qsOrigin" : "revision")} {test.sourceRevision ?? test.revision} →{" "}
          {t("revision")} {reference.revision}
        </small>
        <h3 dir="auto">{test.name}</h3>
        {test.notes && <p>{test.notes}</p>}
        <div className="qr-meta">
          <span>
            {t("qaSteps")}{" "}
            <b>
              {test.route.path.length}
              {!!moved && " → " + (test.route.path.length + moved)}
            </b>
          </span>
          <span>{t(outcomes[test.status])}</span>
        </div>
      </div>
      {!plan.stamp && (
        <div className="qr-diff">
          <b>
            <TriangleAlert /> {t("qrReview")}
          </b>
          {!plan.links ? (
            <p>{t("qrLimit")}</p>
          ) : (
            d &&
            diff && (
              <>
                <p>
                  {t("qaStep")} {d.at} · {t(reasons[d.code])}
                  {diff.subject && (
                    <>
                      {" "}
                      · <bdi>{diff.subject}</bdi>
                    </>
                  )}
                </p>
                <dl>
                  <div>
                    <dt>{t("qaExpected")}</dt>
                    <dd>{diff.expected}</dd>
                  </div>
                  <div>
                    <dt>{t("qaActual")}</dt>
                    <dd>{diff.actual}</dd>
                  </div>
                </dl>
              </>
            )
          )}
          <Button size="sm" variant="tertiary" onPress={() => inspect(test)}>
            {t("qaView")}
          </Button>
        </div>
      )}
      <div className="qr-track-title">
        <strong>{t(moved ? "qrDetails" : "qaTrace")}</strong>
        {proposed.play && (
          <Button size="sm" variant="tertiary" onPress={() => play(proposed.play!)}>
            <Play />
            {t("qrPlay")}
          </Button>
        )}
      </div>
      <div className="qr-track">
        <Windowed items={visits} label={t("qrDetails")} size={10} initialIndex={Math.max(0, focus)}>
          {(v, i) => {
            const scene = index.scenes.get(v.scene)
            const choice = v.via && index.choices.get(v.via)
            return (
              <div key={i} className="qr-visit" data-new={v.inserted} data-error={i === d?.at}>
                <div className="qr-position">{i}</div>
                <div>
                  {v.via && (
                    <small>
                      {v.inserted && <Plus />}
                      {choice ? choice.choice.label || t("continue") : t("removed")}
                    </small>
                  )}
                  <strong>
                    {scene ? sceneLabel(scene.scene, scene.index) + " · " + scene.scene.title : v.scene}
                  </strong>
                </div>
              </div>
            )
          }}
        </Windowed>
      </div>
    </section>
  )
}

export function ReconnectPaths({
  playing,
  items,
  reference,
  index,
  close,
  complete,
  exportSuite,
  play,
  inspect,
}: Props) {
  const t = useT()
  const [rows, load] = useState<Row[]>()
  const [error, warn] = useState<unknown>()
  const [query, search] = useState("")
  const [active, focus] = useState("")
  const [picked, select] = useState(new Set<string>())
  const [busy, wait] = useState(false)
  const [retry, refresh] = useState(0)
  useEffect(() => {
    let live = true
    call<Proposal[]>("storyTestReconnectPreview", { ...reference, tests: items.map(versionOf) })
      .then((data) => {
        if (!live) return
        const cases = new Map(items.map((item) => [item.testId, item]))
        const rows = data.map((plan) => ({ plan, test: cases.get(plan.testId)! }))
        rows.sort((a, b) => Number(!!b.plan.stamp) - Number(!!a.plan.stamp))
        load(rows)
      })
      .catch((e) => {
        if (live) warn(e)
      })
    return () => {
      live = false
    }
  }, [items, reference, retry])
  const filtered = useMemo(() => {
    const term = query.trim().toLocaleLowerCase()
    return (rows ?? []).filter(
      ({ test, plan }) =>
        !term ||
        [test.name, test.notes].some((s) => s.toLocaleLowerCase().includes(term)) ||
        plan.links?.some(({ link }) => {
          const target = index.choices.get(link)?.choice.target
          return target && index.scenes.get(target)?.scene.title.toLocaleLowerCase().includes(term)
        }),
    )
  }, [rows, index, query])
  const current = filtered.find((r) => r.test.testId === active) ?? filtered[0]
  const available = filtered.filter((r) => r.plan.stamp)
  const marked = available.filter((r) => picked.has(r.test.testId)).length
  const selected = (rows ?? []).filter((r) => r.plan.stamp && picked.has(r.test.testId))
  function check(list: Row[], value: boolean) {
    select((old) => {
      const next = new Set(old)
      for (const { test } of list) {
        if (value) next.add(test.testId)
        else next.delete(test.testId)
      }
      return next
    })
  }
  async function submit(backup: boolean) {
    if (busy || !selected.length) return
    wait(true)
    warn(undefined)
    try {
      const changed = selected.map((r) => r.test)
      if (backup) return await exportSuite(changed)
      const receipt = await call<{ tests: StoryTest[]; run: Run }>("storyTestReconnect", {
        ...reference,
        tests: changed.map(versionOf),
        approvals: selected.map((r) => r.plan.stamp),
      })
      complete(receipt.tests, receipt.run)
    } catch (e) {
      warn(e)
    } finally {
      wait(false)
    }
  }
  const stale = (error as { code?: string })?.code === "conflict"
  if (playing) return null
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(v) => {
        if (!v && !busy) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="qr-shell">
        <Modal.Dialog className="qr-dialog" aria-busy={busy}>
          <Modal.Header>
            <Milestone />
            <Modal.Heading>{t("qrOpen")}</Modal.Heading>
            <span className="spacer" />
            {busy ? (
              <Spinner size="sm" aria-label={t("loading")} />
            ) : (
              <Icon label={t("close")} run={close}>
                <X />
              </Icon>
            )}
          </Modal.Header>
          <Modal.Body inert={busy}>
            <p className="qr-intro">{t("qrIntro")}</p>
            {!!error && (
              <div role="alert">
                {stale ? t("qsStale") : failure(t, error)}
                {!rows && !stale && (
                  <Button
                    variant="tertiary"
                    size="sm"
                    onPress={() => {
                      warn(undefined)
                      refresh((n) => n + 1)
                    }}
                  >
                    {t("retry")}
                  </Button>
                )}
              </div>
            )}
            {!rows && !error && <Spinner size="sm" aria-label={t("loading")} />}
            {!!rows && (
              <div className="qr-columns">
                <section className="qr-picker">
                  <WorldSearch label={t("qaSearch")} value={query} update={search} />
                  <div className="qr-summary">
                    {!!available.length && (
                      <SelectionMark
                        label={t("qrCheck")}
                        checked={marked === available.length}
                        partial={!!marked && marked < available.length}
                        set={(b) => check(available, b)}
                      />
                    )}
                    <span>
                      {t("qrReady")} · {available.length}
                    </span>
                    <span>
                      {t("qrReview")} · {filtered.length - available.length}
                    </span>
                  </div>
                  <div className="qr-rows" key={query}>
                    {!filtered.length && <p>{t("noResults")}</p>}
                    <Windowed items={filtered} label={t("qaCases")} size={15}>
                      {(r) => (
                        <div key={r.test.testId} className="qr-row" data-current={r === current}>
                          {r.plan.stamp ? (
                            <SelectionMark
                              label={t("qaPick") + " · " + r.test.name}
                              checked={picked.has(r.test.testId)}
                              set={(b) => {
                                check([r], b)
                                focus(r.test.testId)
                              }}
                            />
                          ) : (
                            <TriangleAlert />
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-pressed={r === current}
                            aria-label={r.test.name}
                            onPress={() => focus(r.test.testId)}
                          >
                            <strong dir="auto">{r.test.name}</strong>
                            <small>
                              {r.plan.stamp ? (
                                <>
                                  <CheckCircle2 />
                                  {t("qrLinks")} · {r.plan.links!.length}
                                </>
                              ) : (
                                t(r.plan.result.first ? reasons[r.plan.result.first.code] : "qrReview")
                              )}
                            </small>
                          </Button>
                        </div>
                      )}
                    </Windowed>
                  </div>
                </section>
                {current && (
                  <RouteReview
                    key={current.test.testId}
                    row={current}
                    {...{ index, inspect, play, reference }}
                  />
                )}
              </div>
            )}
          </Modal.Body>
          <Modal.Footer>
            <small>{t("qrShared")}</small>
            <Button
              size="sm"
              variant="tertiary"
              isDisabled={busy || !selected.length || stale}
              onPress={() => void submit(true)}
            >
              <Download />
              {t("qrBackup")}
            </Button>
            <span className="spacer" />
            <Button size="sm" variant="tertiary" isDisabled={busy} onPress={close}>
              {t("cancel")}
            </Button>
            <Button
              size="sm"
              isDisabled={busy || !selected.length || stale}
              onPress={() => void submit(false)}
            >
              {t("qrApply")} · {selected.length}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
