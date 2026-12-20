import { Button, Checkbox, Dropdown, Kbd, Label, Toolbar, Tooltip } from "@heroui/react"
import {
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowUp,
  BookOpen,
  Brain,
  ChevronDown,
  Columns2,
  Ellipsis,
  Focus,
  Keyboard,
  Layers2,
  Layers3,
  MessageSquare,
  Parentheses,
  Redo2,
  Settings2,
  Tags,
  TextSelect,
  Undo2,
  UsersRound,
  Waypoints,
} from "lucide-react"
import { useLayoutEffect, useRef, useState, type ComponentProps } from "react"
import { flushSync } from "react-dom"
import { AlternateButton } from "./AlternateLinks"
import { dualShortcut } from "./DualRow"
import { EmphasisTools } from "./ScriptEmphasis"
import { useT } from "./i18n"
import type { Kind } from "./model"
import { scriptTools, type ScriptTool } from "./panelLayout"
import { accelerator, keys } from "./shortcuts"
import { Icon, Menu, Popup } from "./ui"
import { paragraphKinds } from "./writingKeys"
import "./script-toolbar.css"

const symbols = {
  action: AlignLeft,
  dialogue: MessageSquare,
  parenthetical: Parentheses,
  transition: AlignRight,
}
const icons = {
  dualTitle: Columns2,
  pgSelect: TextSelect,
  wtTitle: UsersRound,
  altTitle: Layers2,
  cbBeats: Layers3,
  bdTagLine: Tags,
  knLine: Brain,
  wctLine: Waypoints,
  read: BookOpen,
  focus: Focus,
  shortcuts: Keyboard,
}
const hints: Partial<Record<ScriptTool, string>> = {
  dualTitle: dualShortcut,
  altTitle: keys.altTitle,
  cbBeats: accelerator("Enter", "Shift"),
  bdTagLine: keys.bdTagLine,
}

type Action = { run: () => void; label?: string; chosen?: boolean }
export type ToolSelection = { pins: ScriptTool[]; pin: (tools: ScriptTool[]) => void }

function Customize({ pins, pin, close }: ToolSelection & { close: () => void }) {
  const t = useT()
  const [selected, select] = useState(pins)
  const order = [...selected, ...scriptTools.filter((id) => !selected.includes(id))]
  const list = useRef<HTMLDivElement>(null)
  function move(id: ScriptTool, index: number, by: number) {
    const next = [...selected]
    next.splice(index, 1)
    next.splice(index + by, 0, id)
    select(next)
    requestAnimationFrame(() => {
      const row = list.current?.querySelector<HTMLElement>('[data-tool="' + id + '"]')
      if (!row || row.contains(document.activeElement)) return
      row.querySelector<HTMLButtonElement>("button:enabled")?.focus()
    })
  }
  return (
    <Popup
      title={t("stCustomize")}
      close={close}
      submit={() => {
        pin(selected)
        close()
      }}
    >
      <p className="st-hint">{t("stHint")}</p>
      <div className="st-list" ref={list}>
        {order.map((id, index) => {
          const Glyph = icons[id]
          const checked = index < selected.length
          return (
            <div className="row" key={id} data-tool={id} data-selected={checked}>
              <Checkbox
                isSelected={checked}
                aria-label={t(id)}
                onChange={(on) => select(on ? [...selected, id] : selected.filter((key) => key !== id))}
              >
                <Checkbox.Content>
                  <Checkbox.Control>
                    <Checkbox.Indicator />
                  </Checkbox.Control>
                  <Glyph size={15} />
                  <Label>{t(id)}</Label>
                </Checkbox.Content>
              </Checkbox>
              {checked && (
                <>
                  <Icon label={t("up") + " · " + t(id)} disabled={!index} run={() => move(id, index, -1)}>
                    <ArrowUp />
                  </Icon>
                  <Icon
                    label={t("down") + " · " + t(id)}
                    disabled={index === selected.length - 1}
                    run={() => move(id, index, 1)}
                  >
                    <ArrowDown />
                  </Icon>
                </>
              )}
            </div>
          )
        })}
      </div>
      <Button className="st-default" size="sm" variant="tertiary" onPress={() => select([...scriptTools])}>
        {t("playDefaults")}
      </Button>
    </Popup>
  )
}

type Props = ToolSelection & {
  kind: Kind
  change: (kind: Kind) => void
  line?: string
  undo: (redo?: boolean) => void
  canUndo: boolean
  canRedo: boolean
  formatting: Omit<ComponentProps<typeof EmphasisTools>, "compact">
  actions: Partial<Record<ScriptTool, Action>>
}

export function ScriptToolbar({
  kind,
  change,
  line,
  undo,
  canUndo,
  canRedo,
  formatting,
  actions,
  pins,
  pin,
}: Props) {
  const t = useT()
  const Symbol = symbols[kind]
  const [custom, customize] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const last = useRef<Element | null>(null)
  useLayoutEffect(() => {
    const bar = root.current!
    let measured = bar.clientWidth
    setWidth(measured)
    // A closing dialog can still have observed scroll panes after the
    // toolbar becomes active. Finish the current delivery before React
    // changes layout, and read the final width if the split moved again.
    let frame = 0
    const observer = new ResizeObserver(() => {
      if (frame || bar.clientWidth === measured) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (bar.clientWidth === measured) return
        measured = bar.clientWidth
        last.current = bar.contains(document.activeElement) ? document.activeElement : null
        flushSync(() => setWidth(measured))
      })
    })
    observer.observe(bar)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [])
  useLayoutEffect(() => {
    if (last.current && !last.current.isConnected && document.activeElement === document.body)
      root.current?.querySelector<HTMLButtonElement>(".script-overflow")?.focus()
    last.current = null
  }, [width])

  // 28px controls at a 30px pitch. Keep the type name and full formatting
  // group as long as possible, then spend the remaining space in pin order.
  const narrow = width < 340
  const compact = width < 540
  const available = pins.filter((id) => actions[id])
  const room = width - 120 - (narrow ? 42 : 158) - (line ? (compact ? 36 : 126) : 0)
  const visible = available.slice(0, Math.max(0, Math.floor(room / 30)))
  let spare = room - visible.length * 30
  const captions = new Set<ScriptTool>()
  for (const id of ["read", "wtTitle", "focus"] as const) {
    const cost = id === "read" ? 58 : 112
    if (visible.includes(id) && spare >= cost) {
      captions.add(id)
      spare -= cost
    }
  }
  const more = t("more") + " · " + t("script")
  const heading = (id: ScriptTool) => actions[id]?.label ?? t(id)
  return (
    <>
      <Toolbar
        className="edit-tools row st-bar"
        ref={root}
        aria-label={t("stBar")}
        aria-keyshortcuts="Alt+F10"
      >
        <Icon label={t("undo")} run={() => undo()} disabled={!canUndo}>
          <Undo2 />
        </Icon>
        <Icon label={t("redo")} run={() => undo(true)} disabled={!canRedo}>
          <Redo2 />
        </Icon>
        <Menu
          label={t("block")}
          valueLabel={t(kind)}
          style={"type-btn" + (narrow ? " st-narrow" : "")}
          items={paragraphKinds.map((id, i) => {
            const Glyph = symbols[id]
            return { id, label: t(id), icon: <Glyph />, shortcut: accelerator(String(i + 1)) }
          })}
          select={(id) => change(id as Kind)}
        >
          <Symbol />
          {!narrow && <span className="ellipsis">{t(kind)}</span>}
          <ChevronDown size={13} />
        </Menu>
        {line && <EmphasisTools {...formatting} compact={compact} />}
        <span className="spacer" />
        {visible.map((id) => {
          const Glyph = icons[id]
          const action = actions[id]!
          if (id === "altTitle" && line) return <AlternateButton key={id} place="toolbar" id={line} />
          const label = heading(id)
          const hint = label + (hints[id] ? " · " + hints[id] : "")
          return (
            <Tooltip key={id} delay={400}>
              <Button
                variant="ghost"
                size="sm"
                isIconOnly={!captions.has(id)}
                data-tool={id}
                aria-label={id === "dualTitle" ? hint : label}
                className={
                  "tool" + (id === "dualTitle" ? " dual-tool" : "") + (action.chosen ? " chosen" : "")
                }
                onPress={action.run}
              >
                <Glyph />
                {captions.has(id) && <span className="ellipsis">{label}</span>}
              </Button>
              <Tooltip.Content>{hint}</Tooltip.Content>
            </Tooltip>
          )
        })}
        <Dropdown>
          <Button variant="ghost" size="sm" isIconOnly className="tool script-overflow" aria-label={more}>
            <Ellipsis />
          </Button>
          <Dropdown.Popover className="st-menu" placement="bottom end">
            <Dropdown.Menu
              aria-label={more}
              onAction={(id) => {
                if (id === "custom") customize(true)
                else actions[id as ScriptTool]?.run()
              }}
            >
              {scriptTools
                .filter((id) => actions[id])
                .map((id) => {
                  const Glyph = icons[id]
                  return (
                    <Dropdown.Item key={id} id={id} textValue={heading(id)}>
                      <Glyph />
                      <span>{heading(id)}</span>
                      {hints[id] && <Kbd variant="light">{hints[id]}</Kbd>}
                    </Dropdown.Item>
                  )
                })}
              <Dropdown.Item id="custom" textValue={t("stCustomize")}>
                <Settings2 />
                <span>{t("stCustomize")}</span>
              </Dropdown.Item>
            </Dropdown.Menu>
          </Dropdown.Popover>
        </Dropdown>
      </Toolbar>
      {custom && <Customize pins={pins} pin={pin} close={() => customize(false)} />}
    </>
  )
}
