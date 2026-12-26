import { useMemo, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { Archive, Link2, TriangleAlert } from "lucide-react"
import { call, download, type Failure } from "./api"
import { AudioDialog } from "./AudioDialog"
import { failure, useT } from "./i18n"
import { number, type Project } from "./model"
import { recordingTrack, type Session } from "./recordingModel"
import { formatClock } from "./timing"
import { SelectionMark } from "./ui"
import { delivery, selections, sizeMiB, type ApplyAudio } from "./wav"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"

type Props = {
  session: Session
  project: Pick<Project, "id" | "assets" | "revision" | "scenes">
  apply?: ApplyAudio
  mode: "zip" | "link"
  close: () => void
}

export function AudioHandoff({ session, project, apply, mode, close }: Props) {
  const t = useT(),
    link = mode === "link"
  // Freeze the set of reviewed choices while the parent can refresh in the background.
  const [initial] = useState(session)
  const { locale } = initial.plan
  const rows = useMemo(() => selections(initial), [initial])
  const assets = useMemo(() => {
    const names = new Map(project.assets?.map((a) => [a.id, a.name]))
    const clips = new Map<string, string>()
    for (const scene of project.scenes)
      for (const block of scene.blocks) {
        const { audioId } = recordingTrack(block, locale)
        if (audioId) clips.set(block.id, names.get(audioId) ?? "")
      }
    return clips
  }, [project, locale])
  const { version, sessionId } = initial.summary
  const stale = session.summary.version !== version || project.revision !== initial.currentRevision
  const [query, search] = useState("")
  const [selected, select] = useState(() => {
    const counts = new Map<string, number>()
    for (const r of rows) counts.set(r.lineId, (counts.get(r.lineId) ?? 0) + 1)
    return new Set(
      rows
        .filter((r) => !link || (counts.get(r.lineId) === 1 && !assets.has(r.lineId)))
        .map((r) => r.row.readId),
    )
  })
  const [fit, match] = useState(true)
  const [busy, wait] = useState(false)
  const [error, warn] = useState<unknown>()
  const shown = rows.filter(({ row, index }) =>
    [row.text, number(index), row.variant, row.filename].some((v) =>
      v.toLowerCase().includes(query.trim().toLowerCase()),
    ),
  )
  const marked = shown.filter((r) => selected.has(r.row.readId)).length
  const { group, reason, bytes } = delivery(shown, selected, link)
  const caution = group.filter((r) => r.warnings.length)
  const title = t(link ? "waLink" : "waZip")
  async function confirm() {
    if (stale || busy || reason || !group.length) return
    wait(true)
    warn(undefined)
    try {
      const readIds = group.map((r) => r.row.readId)
      const revision = initial.currentRevision
      if (link) {
        if (!apply) throw { code: "forbidden" }
        await apply(sessionId, version, revision, readIds, !locale && fit)
      }
      else {
        const bytes = await call<string>("recordingAudioExport", {
          id: project.id,
          sessionId,
          version,
          revision,
          readIds,
        })
        if (!(await download("Plotema - " + sessionId.slice(0, 8), "zip", bytes))) return
      }
      close()
    } catch (e) {
      warn((e as Failure)?.code === "conflict" ? { code: "waChanged" } : e)
    } finally {
      wait(false)
    }
  }
  return (
    <AudioDialog
      title={title}
      busy={busy}
      close={close}
      error={stale ? t("recApplyConflict") : error ? failure(t, error) : reason ? t(reason) : undefined}
      footer={
        <>
          <small>
            {t("waSelected")} · {group.length} / {shown.length} · {sizeMiB(bytes)}
          </small>
          <span className="spacer" />
          <Button size="sm" isDisabled={busy} variant="tertiary" onPress={close}>
            {t("cancel")}
          </Button>
          <Button
            size="sm"
            isDisabled={busy || !!reason || !group.length || stale}
            onPress={() => void confirm()}
          >
            {busy ? <Spinner size="sm" /> : link ? <Link2 /> : <Archive />}
            {title} · {group.length}
          </Button>
        </>
      }
    >
      <strong>{t("language")} · {locale || t("locOriginal")}</strong>
      <p>{t(link ? (locale ? "waToTranslation" : "waToScript") : "waDelivery")}</p>
      <small>
        {t("waExcluded")} · {initial.plan.reads.length - rows.length} · {t("revision")}{" "}
        {initial.currentRevision}
      </small>
      <div className="wa-delivery" inert={busy || stale}>
        {link && !locale && (
          <div className="wa-fit">
            <SelectionMark label={t("waFit")} checked={fit} set={match} caption />
            <small>{t("waFitHint")}</small>
          </div>
        )}
        {!rows.length ? (
          <p>{t("waNoFiles")}</p>
        ) : (
          <>
            <div className="wa-row wa-select">
              <SelectionMark
                label={t("waAll")}
                checked={marked > 0 && marked === shown.length}
                partial={!!marked && marked < shown.length}
                set={(v) => {
                  const next = new Set(selected)
                  for (const r of shown) {
                    if (v) next.add(r.row.readId)
                    else next.delete(r.row.readId)
                  }
                  select(next)
                }}
              />
              <WorldSearch label={t("waFilter")} value={query} update={search} />
              <strong>
                {shown.length} / {rows.length}
              </strong>
            </div>
            {!!caution.length && (
              <p className="wa-warn">
                {t("waWarnings")} · {caution.length}
              </p>
            )}
            <Windowed key={query} label={title} items={shown} size={12}>
              {({ row, audio, index, lineId, warnings }) => (
                <article key={row.readId} className="wa-row">
                  <SelectionMark
                    label={row.filename}
                    checked={selected.has(row.readId)}
                    set={(v) => {
                      const next = new Set(selected)
                      if (v) next.add(row.readId)
                      else next.delete(row.readId)
                      select(next)
                    }}
                  />
                  <div className="wa-expand">
                    <strong dir="auto">
                      {number(index)} · {row.text}
                    </strong>
                    <small>
                      {row.variant && row.variant + " · "}
                      {row.filename}
                    </small>
                    {link && assets.has(lineId) && (
                      <small className="wa-warn">
                        {t("waReplace")} · {assets.get(lineId)}
                      </small>
                    )}
                    {warnings.length > 0 && (
                      <small className="wa-warn">
                        <TriangleAlert />
                        {warnings.map((k) => t(k)).join(" · ")}
                      </small>
                    )}
                  </div>
                  <div className="wa-file">
                    <span>{formatClock(audio.durationMs)}</span>
                    <small>{sizeMiB(audio.bytes)}</small>
                  </div>
                </article>
              )}
            </Windowed>
          </>
        )}
      </div>
    </AudioDialog>
  )
}
