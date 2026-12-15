import { Button, Dropdown, Tabs } from "@heroui/react"
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  LayoutGrid,
  PanelsTopLeft,
  SlidersHorizontal,
} from "lucide-react"
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { Language, useT, type Translate } from "./i18n"
import { type Page } from "./model"
import { Icon, Menu, type Item } from "./ui"
import { viewIcons, viewTabs } from "./viewIcons"
import { builtins, parseViewSets, viewSetKey, tabsFor, visibleTabs, type ViewSets } from "./viewSets"
import { tabPages } from "./tabPages"
import "./viewSets.css"

export const allViews = viewTabs.map(([id]) => id as Page)

export function setName(t: Translate, model: ViewSets, id: string) {
  const preset = builtins.find((key) => key === id)
  return !preset
    ? (model.custom.find((set) => set.id === id)?.name ?? t("vsAll"))
    : t(preset === "all" ? "vsAll" : preset)
}

function readSets(key: string) {
  try {
    return parseViewSets(localStorage.getItem(key))
  } catch {
    return parseViewSets(null)
  }
}

export function useViewSets(username?: string) {
  const key = viewSetKey(username)
  const [model, setModel] = useState(() => readSets(key))
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === key || event.key === null) setModel(readSets(key))
    }
    window.addEventListener("storage", sync)
    return () => window.removeEventListener("storage", sync)
  }, [key])
  function save(next: ViewSets, base = model) {
    try {
      const current = parseViewSets(localStorage.getItem(key))
      if (JSON.stringify(current) !== JSON.stringify(base)) {
        setModel(current)
        return "vsStale" as const
      }
      localStorage.setItem(key, JSON.stringify(next))
      setModel(next)
    } catch {
      return "vsLocal" as const
    }
  }
  return { model, save }
}
type Settings = ReturnType<typeof useViewSets>

function SwitchSet({
  settings,
  edit,
  failed,
}: {
  settings: Settings
  edit: () => void
  failed: (error: "vsLocal" | "vsStale") => void
}) {
  const t = useT()
  const { model, save } = settings
  const label = setName(t, model, model.active)
  const currentLabel = useId()
  const item = (id: string, text: string, count: number) => {
    return (
      <Dropdown.Item key={id} id={"pick/" + id} textValue={text} aria-label={text}>
        <span className="vs-check">{model.active === id && <Check />}</span>
        <span className="vs-name">{text}</span>
        <small>{count}</small>
      </Dropdown.Item>
    )
  }
  return (
    <Dropdown>
      <Button
        className="vs-switch"
        size="sm"
        variant="ghost"
        aria-label={t("vsSwitch")}
        aria-describedby={currentLabel}
      >
        <PanelsTopLeft />
        <span id={currentLabel} className="ellipsis">
          {label}
        </span>
        <ChevronDown />
      </Button>
      <Dropdown.Popover placement="bottom start" className="vs-list">
        <Dropdown.Menu
          aria-label={t("vsSets")}
          onAction={(key) => {
            if (key === "edit") return edit()
            const error = save({ ...model, active: String(key).slice(5) })
            if (error) failed(error)
          }}
        >
          <Dropdown.Section aria-label={t("vsSets")}>
            {builtins.map((id) => item(id, setName(t, model, id), tabsFor(model, allViews, id).length))}
          </Dropdown.Section>
          {model.custom.length > 0 && (
            <Dropdown.Section aria-label={t("vsMy")}>
              {model.custom.map((c) => item(c.id, c.name, c.tabs.length))}
            </Dropdown.Section>
          )}
          <Dropdown.Section>
            <Dropdown.Item id="edit" textValue={t("vsEdit")}>
              <SlidersHorizontal />
              {t("vsEdit")}
            </Dropdown.Item>
          </Dropdown.Section>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  )
}

function ViewTabs({ tabs, page, select }: { tabs: Page[]; page: Page; select: (v: Page) => void }) {
  const t = useT()
  const language = useContext(Language)
  const views = visibleTabs(tabs, page)
  const temporary = useId()
  const order = views.join("/")
  const host = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ index: 0, total: 1 })
  const listRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = host.current!
    const list = listRef.current!
    let buttons: HTMLElement[] = []
    let text: HTMLElement[] = []
    function resize() {
      if (!box.clientWidth || !buttons.length) return
      const style = getComputedStyle(buttons[0])
      const arrow = parseFloat(getComputedStyle(box).getPropertyValue("--vs-arrow"))
      const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
      const glyph = buttons[0].querySelector("svg")!.getBoundingClientRect().width
      const gap = glyph ? parseFloat(style.columnGap) : 0
      const widths = text.map((b) => b.getBoundingClientRect().width + padding + glyph + gap + 1)
      const { viewport, starts, sizes, gap: tail } = tabPages(box.clientWidth, widths, arrow)
      const selected = buttons.findIndex((b) => b.dataset.view === page)
      const index = Math.max(
        0,
        starts.findLastIndex((i) => i <= selected),
      )
      box.dataset.paged = String(starts.length > 1)
      list.style.setProperty("--vs-tail", tail + "px")
      buttons.forEach((b, i) => {
        b.style.width = sizes[i] + "px"
        b.style.scrollSnapAlign = starts.includes(i) ? "start" : "none"
      })
      list.scrollLeft = viewport * index
      setPosition((old) =>
        old.index === index && old.total === starts.length ? old : { index, total: starts.length },
      )
    }
    // React Aria builds the collection separately. On initial mount, or
    // after a set change, the new tabs can arrive after this layout effect.
    const observer = new ResizeObserver(resize)
    function measureTabs() {
      observer.disconnect()
      buttons = Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]'))
      text = buttons.map((b) => b.querySelector("b")!)
      observer.observe(box)
      for (const label of text) observer.observe(label)
      resize()
    }
    const collection = new MutationObserver(measureTabs)
    collection.observe(list, { childList: true })
    measureTabs()
    return () => {
      collection.disconnect()
      observer.disconnect()
    }
  }, [page, order, language])
  function scroll(direction: number) {
    const list = listRef.current!
    list.scrollTo({
      left: (position.index + direction) * list.clientWidth,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    })
  }
  return (
    <div ref={host} className="vs-strip">
      <span hidden id={temporary}>
        {t("vsTemporary")}
      </span>
      <Button
        variant="ghost"
        size="sm"
        isIconOnly
        className="vs-arrow"
        aria-label={t("vsPrev")}
        isDisabled={!position.index}
        onPress={() => scroll(-1)}
      >
        <ChevronLeft />
      </Button>
      <Tabs className="work-tabs" selectedKey={page} onSelectionChange={(key) => select(key as Page)}>
        <Tabs.List
          ref={listRef}
          aria-label={t("view")}
          onScroll={(e) => {
            const el = e.currentTarget
            const index = Math.round(el.scrollLeft / el.clientWidth)
            if (Number.isFinite(index)) setPosition((old) => (index === old.index ? old : { ...old, index }))
          }}
        >
          {views.map((id) => {
            const extra = !tabs.includes(id)
            return (
              <Tabs.Tab
                key={id}
                id={id}
                data-view={id}
                data-extra={extra || undefined}
                aria-label={t(id)}
                aria-describedby={extra ? temporary : undefined}
              >
                {viewIcons[id]}
                <span className="vs-text">
                  <b>{t(id)}</b>
                </span>
                <Tabs.Indicator />
              </Tabs.Tab>
            )
          })}
        </Tabs.List>
      </Tabs>
      <Button
        variant="ghost"
        size="sm"
        isIconOnly
        className="vs-arrow"
        aria-label={t("vsNext")}
        isDisabled={position.index >= position.total - 1}
        onPress={() => scroll(1)}
      >
        <ChevronRight />
      </Button>
    </div>
  )
}

export function ViewBar({
  page,
  select,
  go,
  settings,
  edit,
  failed,
  tools,
  act,
}: {
  page: Page
  select: (v: Page) => void
  go: () => void
  settings: Settings
  edit: () => void
  failed: (error: "vsLocal" | "vsStale") => void
  tools: (Item & { className?: string })[]
  act: (id: string) => void
}) {
  const t = useT()
  return (
    <>
      <SwitchSet settings={settings} edit={edit} failed={failed} />
      <div className="bar row">
        <ViewTabs page={page} select={select} tabs={tabsFor(settings.model, allViews)} />
        <Button className="nav-switch" size="sm" variant="ghost" aria-label={t("navPalette")} onPress={go}>
          <LayoutGrid />
          <span>{t("navGo")}</span>
          <kbd>Ctrl G</kbd>
        </Button>
        <div className="vs-controls">
          {tools.map(({ id, icon, label, disabled, className }) => (
            <Icon key={id} label={label} disabled={disabled} className={className} run={() => act(id)}>
              {icon}
            </Icon>
          ))}
        </div>
        <Menu style="vs-compact" label={t("vsTools")} items={tools} select={act}>
          <Ellipsis />
        </Menu>
      </div>
    </>
  )
}
