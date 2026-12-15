import { Button, Input, Modal, TextField, Label } from "@heroui/react"
import { ArrowDown, ArrowUp, Check, Copy, GripVertical, Plus, Search, Trash2, X } from "lucide-react"
import { type PointerEvent, useEffect, useRef, useState } from "react"
import { useT } from "./i18n"
import { type Page, uid } from "./model"
import { sectionNames, sections } from "./navigation"
import { viewIcons } from "./viewIcons"
import { allViews, setName } from "./ViewBar"
import type { useViewSets } from "./useViewSets"
import { builtins, deleteSet, reorderTabs, saveSet, tabsFor, validViewName } from "./viewSets"
import { Icon } from "./ui"

// Keep reordering inside the list. A native HTML drag can swallow the
// next pointerdown on WebKit, leaving press controls unresponsive.
function useTabDrag(tabs: readonly Page[], move: (from: Page, to?: Page) => void) {
  const [target, hover] = useState<Page>()
  const drag = useRef<
    { pointer: number; view: Page; x: number; y: number; moved: boolean; frame?: number } | undefined
  >(undefined)
  function stop() {
    if (drag.current?.frame !== undefined) cancelAnimationFrame(drag.current.frame)
    drag.current = undefined
  }
  function cancel() {
    stop()
    hover(undefined)
  }
  function at(row: HTMLElement, x: number, y: number) {
    const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-tab]")
    if (hit && hit.parentElement === row.parentElement) return tabs.find((tab) => tab === hit.dataset.tab)
  }
  function begin(e: PointerEvent<HTMLLIElement>, view: Page) {
    const el = e.target as Element
    if (drag.current || !e.isPrimary || e.button !== 0 || el.closest("button")) return
    if (e.pointerType === "touch" && !el.closest(".vs-grip")) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { pointer: e.pointerId, view, x: e.clientX, y: e.clientY, moved: false }
  }
  function track({ currentTarget: row, pointerId, clientX: x, clientY: y }: PointerEvent<HTMLLIElement>) {
    const active = drag.current
    if (!active || active.pointer !== pointerId) return
    if (!active.moved && Math.hypot(active.x - x, active.y - y) < 4) return
    active.moved = true
    if (active.frame !== undefined) cancelAnimationFrame(active.frame)
    const list = row.parentElement!
    const preview = () => {
      if (!row.isConnected || drag.current !== active) return
      const { top, bottom, left, right } = list.getBoundingClientRect()
      const delta = y < top + 24 ? -7 : y > bottom - 24 ? 7 : 0
      if (delta && x >= left && x <= right && y >= top && y <= bottom) {
        const before = list.scrollTop
        list.scrollTop += delta
        if (list.scrollTop !== before) active.frame = requestAnimationFrame(preview)
      }
      hover(at(row, x, y))
    }
    preview()
  }
  function finish(e: PointerEvent<HTMLLIElement>) {
    const active = drag.current
    if (active?.pointer !== e.pointerId) return
    cancel()
    if (active.moved && e.type === "pointerup") move(active.view, at(e.currentTarget, e.clientX, e.clientY))
  }
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape" || !drag.current) return
      e.stopPropagation()
      e.preventDefault()
      cancel()
    }
    window.addEventListener("keydown", escape, true)
    return () => {
      window.removeEventListener("keydown", escape, true)
      stop()
    }
  }, [])
  return { target, begin, track, finish }
}

export default function ViewSetEditor({
  settings,
  page,
  close,
}: {
  settings: ReturnType<typeof useViewSets>
  page: Page
  close: () => void
}) {
  const t = useT()
  // Keep the original snapshot until the dialog closes. Another window can
  // update the bar, but it must not replace a draft or receive a stale save.
  const [base] = useState(settings.model)
  const original = base.custom.find((s) => s.id === base.active)
  const [id, identify] = useState(original?.id)
  const [name, rename] = useState(original?.name ?? "")
  const [tabs, arrange] = useState(() => tabsFor(base, allViews))
  const [query, filter] = useState("")
  const [deleting, confirm] = useState(false)
  const [error, fail] = useState<"vsLocal" | "vsStale">()
  const input = useRef<HTMLInputElement>(null)
  const order = useRef<HTMLOListElement>(null)
  const drag = useTabDrag(tabs, move)
  const trimmed = name.trim().normalize("NFC").toLowerCase()
  const conflict =
    !validViewName(name, base, id) ||
    builtins.some((key) => setName(t, base, key).toLowerCase().normalize("NFC") === trimmed)
  const invalid = conflict || !tabs.length || error === "vsStale"
  const matches = (view: Page) => t(view).toLowerCase().includes(query.trim().toLowerCase())
  function persist(remove = false) {
    if (!remove && invalid) return
    const next = remove ? deleteSet(base, id!) : saveSet(base, id ?? uid(), name, tabs)
    const issue = settings.save(next, base)
    if (issue) fail(issue)
    else close()
  }
  function reveal(view: Page, focus = false) {
    requestAnimationFrame(() => {
      const row = order.current?.querySelector<HTMLElement>('[data-tab="' + view + '"]')
      row?.scrollIntoView({ block: "nearest" })
      if (focus)
        row?.querySelector<HTMLButtonElement>(".vs-move:not(:disabled)")?.focus({ preventScroll: true })
    })
  }
  function toggle(view: Page) {
    if (tabs.includes(view)) arrange(tabs.filter((tab) => tab !== view))
    else {
      arrange([...tabs, view])
      reveal(view)
    }
  }
  function move(view: Page, to: Page | undefined, focus = false) {
    if (!to || to === view) return
    arrange(reorderTabs(tabs, view, to))
    reveal(view, focus)
  }
  function copy(empty: boolean) {
    identify(undefined)
    rename("")
    if (empty) arrange([page])
    filter("")
    input.current?.focus()
  }
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <Modal.Container size="full" placement="center" className="vs-shell">
        <Modal.Dialog className="vs-dialog" aria-label={t("vsEdit")}>
          <Modal.CloseTrigger aria-label={t("close")} />
          <Modal.Header>
            <Modal.Heading>{t("vsEdit")}</Modal.Heading>
          </Modal.Header>
          {deleting ? (
            <>
              <Modal.Body>
                <h2>{t("vsConfirm")}</h2>
                <p>{original?.name}</p>
                {error && <p role="alert">{t(error)}</p>}
              </Modal.Body>
              <Modal.Footer>
                <Button size="sm" variant="secondary" onPress={() => confirm(false)}>
                  {t("cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  isDisabled={error === "vsStale"}
                  onPress={() => persist(true)}
                >
                  {t("delete")}
                </Button>
              </Modal.Footer>
            </>
          ) : (
            <>
              <Modal.Body>
                <div className="vs-identity">
                  <TextField fullWidth value={name} onChange={rename} isInvalid={!!trimmed && conflict}>
                    <Label>{t("vsName")}</Label>
                    <Input
                      ref={input}
                      autoComplete="off"
                      placeholder={id ? undefined : t("vsNew")}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) persist()
                      }}
                    />
                  </TextField>
                  {id && (
                    <Button size="sm" variant="secondary" onPress={() => copy(false)}>
                      <Copy />
                      {t("vsCopy")}
                    </Button>
                  )}
                  <Button size="sm" variant="secondary" onPress={() => copy(true)}>
                    <Plus />
                    {t("vsNew")}
                  </Button>
                </div>
                <div className="vs-body">
                  <section>
                    <h2>{t("vsViews")}</h2>
                    <div className="vs-find">
                      <Search />
                      <Input
                        value={query}
                        aria-label={t("vsFilter")}
                        onChange={(e) => filter(e.target.value)}
                        placeholder={t("vsFilter")}
                      />
                    </div>
                    <div className="vs-source">
                      {sectionNames.map((section) => {
                        const views = sections[section].filter(matches)
                        return !views.length ? null : (
                          <div key={section}>
                            <h3>{t(section)}</h3>
                            {views.map((view) => {
                              const included = tabs.includes(view)
                              return (
                                <Button
                                  key={view}
                                  size="sm"
                                  variant="ghost"
                                  aria-pressed={included}
                                  onPress={() => toggle(view)}
                                >
                                  {viewIcons[view]}
                                  <span>{t(view)}</span>
                                  {included ? <Check /> : <Plus />}
                                </Button>
                              )
                            })}
                          </div>
                        )
                      })}
                      {!allViews.some(matches) && <small>{t("noResults")}</small>}
                    </div>
                  </section>
                  <section>
                    <h2>
                      {t("vsOrder")}
                      <small aria-live="polite">
                        {tabs.length} / {allViews.length}
                      </small>
                    </h2>
                    <ol ref={order} className="vs-order">
                      {tabs.map((view, i) => {
                        const title = t(view)
                        return (
                          <li
                            key={view}
                            data-tab={view}
                            data-drop={drag.target === view || undefined}
                            onPointerDown={(e) => drag.begin(e, view)}
                            onPointerMove={drag.track}
                            onPointerUp={drag.finish}
                            onPointerCancel={drag.finish}
                            onLostPointerCapture={drag.finish}
                            onKeyDown={(e) => {
                              if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
                                e.preventDefault()
                                move(view, tabs[i + (e.key === "ArrowUp" ? -1 : 1)], true)
                              }
                            }}
                          >
                            <GripVertical className="vs-grip" />
                            {viewIcons[view]}
                            <span>{title}</span>
                            <Icon
                              className="vs-move"
                              label={t("up") + " · " + title}
                              disabled={!i}
                              run={() => move(view, tabs[i - 1], i === 1)}
                            >
                              <ArrowUp />
                            </Icon>
                            <Icon
                              className="vs-move"
                              label={t("down") + " · " + title}
                              disabled={i === tabs.length - 1}
                              run={() => move(view, tabs[i + 1], i === tabs.length - 2)}
                            >
                              <ArrowDown />
                            </Icon>
                            <Icon label={t("accessRemove") + " · " + title} run={() => toggle(view)}>
                              <X />
                            </Icon>
                          </li>
                        )
                      })}
                    </ol>
                  </section>
                </div>
                {error || !tabs.length || (!!trimmed && conflict) ? (
                  <p role="alert">{t(error ?? (!tabs.length ? "vsEmpty" : "vsConflict"))}</p>
                ) : (
                  <small>{t("vsHint")}</small>
                )}
              </Modal.Body>
              <Modal.Footer>
                {id && (
                  <Icon label={t("vsDelete")} run={() => confirm(true)}>
                    <Trash2 />
                  </Icon>
                )}
                <span className="spacer" />
                <Button size="sm" variant="secondary" onPress={close}>
                  {t("cancel")}
                </Button>
                <Button size="sm" variant="primary" isDisabled={invalid} onPress={() => persist()}>
                  {t("vsSave")}
                </Button>
              </Modal.Footer>
            </>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
