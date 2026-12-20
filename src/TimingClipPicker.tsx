import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Spinner } from "@heroui/react"
import { Check, Headphones } from "lucide-react"
import { call, type Failure } from "./api"
import { assetIndex, filterAssets, mediaSize } from "./assetIndex"
import { failure, useT } from "./i18n"
import type { Asset, Project } from "./model"
import { Pager } from "./ScriptRoster"
import { Audition } from "./TimingAudio"
import { audioChoices, clipLabel, type AudioChoice } from "./timingSound"
import { Icon, Popup } from "./ui"

type Page = { rows: AudioChoice[]; matches: number; pageSize: number; offset?: number }
type Props = {
  project: Project
  current?: string
  choose: (asset: Asset) => void
  close: () => void
} & ({ paged: true; denied: () => void } | { paged?: false; denied?: never })

export function TimingClipPicker({ project, current, choose, close, denied, paged }: Props) {
  const t = useT()
  const { id, revision } = project
  const [query, search] = useState("")
  const [offset, move] = useState<number>()
  const locateId = offset === undefined ? current : undefined
  const attached = useRef<HTMLButtonElement>(null)
  const [retry, again] = useState(0)
  const [preview, listen] = useState<string>()
  const input = useRef<HTMLInputElement>(null)
  const player = useRef<HTMLElement>(null)
  // Only remote pages depend on the saved revision. Remounting local rows
  // on autosave breaks a press in progress and loses the list position.
  const key = JSON.stringify([id, paged ? revision : null, query, offset, locateId, retry])
  const [result, receive] = useState<{ key: string; page?: Page; error?: Failure }>()
  const { page: remote, error } = result?.key === key ? result : {}
  const local = useMemo(() => paged ? undefined : {
    clips: audioChoices(project.assets),
    index: assetIndex(project),
  }, [project, paged])
  const page = useMemo(() => {
    if (!local) return remote
    const hits = filterAssets(local.clips, local.index, "audio", query)
    const index = locateId ? hits.findIndex((a) => a.id === locateId) : 0
    const start = offset ?? Math.max(0, Math.floor(index / 40) * 40)
    return { rows: hits.slice(start, start + 40), matches: hits.length, pageSize: 40, offset: start }
  }, [local, remote, offset, query, locateId])
  const clip = page?.rows.find((a) => a.id === preview)
  const onDenied = useRef(denied)
  useLayoutEffect(() => { onDenied.current = denied }, [denied])
  useEffect(() => {
    if (local) return
    let live = true
    const timer = window.setTimeout(() => {
      call<Page>("scriptAssets", { id, revision, query, offset, locateId, filter: "audio", audioDetails: true })
        .then((page) => { if (live) receive({ key, page }) })
        .catch((error) => {
          if (!live) return
          if (error?.code === "forbidden") onDenied.current?.()
          receive({ key, error })
        })
    }, query && !offset ? 160 : 0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [key, id, revision, query, offset, locateId, local])
  const located = page && locateId
  const previewId = clip?.id
  useLayoutEffect(() => {
    if (located) attached.current?.scrollIntoView({ block: "nearest" })
  }, [located])
  useLayoutEffect(() => {
    if (previewId) player.current?.focus()
  }, [previewId])
  useLayoutEffect(() => {
    // A headphone tooltip may consume Escape during document capture. Only
    // intercept it in this picker, leaving the timing dialog underneath open.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || !(event.target instanceof Element)) return
      const dialog = input.current?.closest('[role="dialog"]')
      if (!dialog || event.target.closest('[role="dialog"]') !== dialog) return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    window.addEventListener("keydown", escape, true)
    return () => window.removeEventListener("keydown", escape, true)
  }, [close])
  function attach({ id, hash, mime, name, bytes }: AudioChoice) {
    // The catalog excerpt is for display only. Preserve the authoritative
    // asset record and keep unrelated fields out of timing previews.
    choose({ id, hash, mime, name, bytes, description: "" })
  }
  return (
    <Popup title={t("tmClip")} close={close} wide>
      <Input
        ref={input}
        autoFocus
        aria-label={t("arSearch")}
        placeholder={t("arSearch")}
        value={query}
        onChange={(e) => {
          listen(undefined)
          search(Array.from(e.target.value).slice(0, 192).join(""))
          move(0)
        }}
      />
      {error ? (
        <div role="alert">
          {failure(t, error)}
          <Button size="sm" onPress={() => { input.current?.focus(); again(retry + 1) }}>{t("retry")}</Button>
        </div>
      ) : page ? (
        <>
          <div className="tim-clip-list" key={key}>
            {!page.rows.length && <small>{t("noResults")}</small>}
            {page.rows.map((item) => (
              <div className="tim-clip-row" key={item.id} data-preview={clip?.id === item.id || undefined}>
                <div className="tim-clip-action">
                  <Button variant="ghost" ref={current === item.id ? attached : undefined}
                    aria-current={current === item.id || undefined}
                    aria-describedby={"clip-" + item.position} onPress={() => attach(item)}>
                    <span className="ellipsis" dir="auto" title={item.name}>{item.name}</span>
                    {item.duplicate && <span> · #{item.position + 1}</span>}
                    {current === item.id && <Check size={16} />}
                  </Button>
                  <small className="ellipsis" id={"clip-" + item.position}>
                    {item.description || mediaSize(item.bytes)}
                  </small>
                </div>
                <Icon label={t("tmListen") + " · " + clipLabel(item)} run={() => listen(item.id)}>
                  <Headphones />
                </Icon>
              </div>
            ))}
          </div>
          <Pager roster offset={page.offset ?? offset ?? 0} step={page.pageSize} count={page.matches} move={(next) => {
            input.current?.focus()
            listen(undefined)
            move(next)
          }} />
          {clip && (
            <section className="tim-audio tim-clip-preview" ref={player} tabIndex={-1}
              aria-label={t("tmListen") + " · " + clipLabel(clip)}>
              <div className="row">
                <strong className="ellipsis" dir="auto" title={clip.name}>{clip.name}</strong>
                <small>#{clip.position + 1} · {mediaSize(clip.bytes)}</small>
              </div>
              {clip.description && <small dir="auto">{clip.description}</small>}
              <Audition key={clip.id + ":" + clip.hash} hash={clip.hash}
                onRetry={() => player.current?.focus()}
                access={paged ? { id, revision, denied } : undefined} />
              <Button size="sm" onPress={() => attach(clip)}>{t("tmAttachClip")}</Button>
            </section>
          )}
        </>
      ) : <Spinner size="sm" aria-label={t("loading")} />}
    </Popup>
  )
}
