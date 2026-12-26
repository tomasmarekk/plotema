import { useLayoutEffect, useRef, useState, type ReactNode, type KeyboardEvent, type ComponentProps } from "react"
import {
  Button,
  Checkbox,
  Dropdown,
  Input,
  Kbd,
  Label,
  ListBox,
  Modal,
  Select,
  type Tabs,
  TextArea,
  TextField,
  Tooltip,
  Form,
} from "@heroui/react"
import { CircleCheck, CircleDashed, CircleDot, ChevronDown } from "lucide-react"
import { failure, useT } from "./i18n"
import type { Emphasis, Status } from "./model"
import { Emphasized } from "./Emphasized"
import { SharedCursors } from "./SharedCursors"
import { caretBox } from "./caretBox"

// Authors can choose any swatch. Keep the original hue for backgrounds
// and blend small labels toward the foreground for the current theme.
export function characterInk(color: string) {
  return "color-mix(in srgb, " + color + " var(--character-tint), var(--foreground))"
}

// The editor, inspectors and docks live outside their scrolling tab strips.
// Link the HeroUI tab to the actual content without remounting that content.
export function renderTab(panelId: string | undefined, key: string): ComponentProps<typeof Tabs.Tab>["render"] {
  if (!panelId) return
  return (props, state) => {
    const link = { id: panelId + "-" + key, "aria-controls": state.isSelected ? panelId : undefined }
    return "href" in props ? <a {...props} {...link} /> : <div {...props} {...link} />
  }
}

export function tabPanel(id: string, key: string) {
  return { id, role: "tabpanel", "aria-labelledby": id + "-" + key }
}

// Opening a combo box can focus its input again after the first keystroke.
// Select the saved label on entry, never the query that just opened the list.
export function LookupInput({ onInput, ...props }: ComponentProps<typeof Input>) {
  const typing = useRef(false)
  return (
    <Input
      {...props}
      onMouseDown={(e) => {
        const input = e.currentTarget
        if (e.button !== 0 || input === input.ownerDocument.activeElement) return
        // WebKit otherwise puts the caret back at the end after focus.
        e.preventDefault()
        input.focus()
      }}
      onFocus={(e) => {
        if (!typing.current) e.currentTarget.select()
      }}
      onInput={(e) => {
        typing.current = true
        onInput?.(e)
      }}
      onBlur={() => {
        typing.current = false
      }}
    />
  )
}

export function useReturnFocus(view?: { trigger: Element | null }) {
  const restore = useRef<Element | null>(null)
  useLayoutEffect(() => {
    if (view) restore.current = view.trigger
    else if (restore.current instanceof HTMLElement) {
      // The parent dialog can still be inert until the nested overlay unmounts.
      const target = restore.current
      restore.current = null
      const frame = requestAnimationFrame(() => target.focus({ preventScroll: true }))
      return () => cancelAnimationFrame(frame)
    }
  }, [view])
}

export function Icon({
  ref,
  label,
  children,
  run,
  disabled = false,
  className = "",
}: {
  ref?: ComponentProps<typeof Button>["ref"]
  label: string
  children: ReactNode
  run: () => void
  disabled?: boolean
  className?: string
}) {
  return (
    <Tooltip delay={500}>
      <Button
        ref={ref}
        size="sm"
        isIconOnly
        variant="ghost"
        aria-label={label}
        isDisabled={disabled}
        onPress={run}
        className={"tool " + className}
      >
        {children}
      </Button>
      <Tooltip.Content>{label}</Tooltip.Content>
    </Tooltip>
  )
}
export function StatusIcon({ status }: { status: Status }) {
  const t = useT(),
    Mark = { review: CircleDot, final: CircleCheck, draft: CircleDashed }[status]
  return <Mark className={"marker " + status} size={14} aria-label={t(status)} />
}

export type Item = { id: string; label: string; icon?: ReactNode; shortcut?: string; danger?: boolean; disabled?: boolean }
export function Menu({
  items,
  valueLabel,
  children,
  label,
  select,
  onFocus,
  style = "",
  placement,
  popoverClassName,
}: {
  items: Item[]
  valueLabel?: string
  children: ReactNode
  label: string
  select: (id: string) => void
  onFocus?: ComponentProps<typeof Button>["onFocus"]
  style?: string
  placement?: ComponentProps<typeof Dropdown.Popover>["placement"]
  popoverClassName?: string
}) {
  const [expanded, show] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  // Include the visible selection so voice controls can address it by name.
  const trigger = valueLabel && valueLabel !== label ? label + " · " + valueLabel : label
  useLayoutEffect(() => {
    if (!expanded) return
    // A tooltip can consume Escape in document capture before the focused
    // menu receives it. Only handle events from this menu's own subtree.
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || !(event.target instanceof Element)) return
      if (event.target.closest('[role="menu"]') !== menu.current || !menu.current) return
      event.preventDefault()
      event.stopPropagation()
      show(false)
    }
    window.addEventListener("keydown", escape, true)
    return () => window.removeEventListener("keydown", escape, true)
  }, [expanded])
  return (
    <Dropdown isOpen={expanded} onOpenChange={show}>
      <Button aria-label={trigger} size="sm" variant="ghost" className={style} onFocus={onFocus}>
        {children}
      </Button>
      <Dropdown.Popover placement={placement} className={popoverClassName}>
        <Dropdown.Menu
          aria-label={trigger}
          onAction={(id) => select(String(id))}
          ref={menu}
        >
          {items.map((o) => (
            <Dropdown.Item
              key={o.id}
              id={o.id}
              textValue={o.label}
              isDisabled={o.disabled}
              variant={o.danger ? "danger" : "default"}
            >
              {o.icon}
              {o.label}
              {o.shortcut && <Kbd variant="light">{o.shortcut}</Kbd>}
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  )
}

export function Picker({
  label,
  value,
  options,
  change,
  disabled,
}: {
  label: string
  value: string
  disabled?: boolean
  options: Record<string, string>
  change: (v: string) => void
}) {
  return (
    <Select
      fullWidth
      isDisabled={disabled}
      value={value}
      onChange={(v) => {
        if (v !== null) change(String(v))
      }}
    >
      <Label>{label}</Label>
      <Select.Trigger>
        <Select.Value />
        <Select.Indicator>
          <ChevronDown size={16} />
        </Select.Indicator>
      </Select.Trigger>
      <Select.Popover>
        <ListBox>
          {Object.entries(options).map(([id, name]) => (
            <ListBox.Item id={id} key={id} textValue={name}>
              {name}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
      </Select.Popover>
    </Select>
  )
}

export function Field({
  label,
  value,
  change,
  hint,
  focus = false,
  required = false,
  multi = false,
  secret = false,
}: {
  label: string
  value: string
  change: (s: string) => void
  hint?: string
  focus?: boolean
  required?: boolean
  multi?: boolean
  secret?: boolean
}) {
  return (
    <TextField
      fullWidth
      isRequired={required}
      value={value}
      onChange={change}
      autoFocus={focus}
      type={secret ? "password" : "text"}
      autoComplete={secret ? "current-password" : "off"}
    >
      <Label>{label}</Label>
      {multi ? (
        <TextArea placeholder={hint} rows={4} />
      ) : (
        <Input placeholder={hint} maxLength={secret ? 1024 : 240} />
      )}
    </TextField>
  )
}

// Let the browser lay out text and the caret in one pass where supported.
// Older WebViews still need explicit sizing, including after a font swap.
const growsWithText = typeof CSS !== "undefined" && CSS.supports("field-sizing", "content")
function fitText(input: HTMLTextAreaElement) {
  input.style.height = "0px"
  input.style.height = input.scrollHeight + "px"
}

// When two panes stack, a focused field can move below its scrollport.
// Observe just the active pane. Keep native selection and leave ordinary
// scrolling alone, including scrolling the other pane to read a passage.
function followWritingResize(input: HTMLTextAreaElement) {
  const pane = input.closest<HTMLElement>(".reference-scroll, .page-scroll")
  if (!pane) return
  let width = pane.clientWidth, height = pane.clientHeight, frame = 0
  const observer = new ResizeObserver(() => {
    if (pane.clientWidth === width && pane.clientHeight === height) return
    width = pane.clientWidth
    height = pane.clientHeight
    cancelAnimationFrame(frame)
    // Let auto-growing textareas and wrapped text above the field reflow.
    frame = requestAnimationFrame(() => {
      if (document.activeElement !== input || !height) return
      const area = pane.getBoundingClientRect()
      const box = input.getBoundingClientRect()
      const margin = Math.min(20, height / 8)
      let { top, bottom } = box
      if (box.height > height - 2 * margin) {
        const offset = input.selectionDirection === "backward" ? input.selectionStart : input.selectionEnd
        const caret = caretBox(input, offset)
        top = caret.y
        bottom = top + caret.height
      }
      if (top < area.top + margin) pane.scrollTop += top - area.top - margin
      else if (bottom > area.bottom - margin) pane.scrollTop += bottom - area.bottom + margin
    })
  })
  observer.observe(pane)
  return () => {
    cancelAnimationFrame(frame)
    observer.disconnect()
  }
}

export function WritingArea({
  value,
  placeholder,
  label,
  change,
  keys,
  emphasis,
  focus,
  id,
  style = "",
}: {
  value: string
  placeholder?: string
  label: string
  change: (v: string, input: HTMLTextAreaElement) => void
  emphasis?: readonly Emphasis[]
  keys?: (e: KeyboardEvent<HTMLTextAreaElement>) => void
  focus?: () => void
  id?: string
  style?: string
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const release = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(() => () => release.current?.(), [])
  useLayoutEffect(() => {
    if (!growsWithText) fitText(ref.current!)
  }, [value, style])
  useLayoutEffect(() => {
    if (growsWithText) return
    const input = ref.current!
    let width = input.clientWidth
    const observer = new ResizeObserver(() => {
      if (input.clientWidth !== width) {
        width = input.clientWidth
        fitText(input)
      }
    })
    observer.observe(input)
    const onFonts = () => fitText(input)
    document.fonts.addEventListener("loadingdone", onFonts)
    return () => {
      document.fonts.removeEventListener("loadingdone", onFonts)
      observer.disconnect()
    }
  }, [])
  const input = (
    <TextArea
      key="input"
      ref={ref}
      id={id}
      rows={1}
      aria-label={label}
      className={"writing " + style}
      placeholder={placeholder}
      value={value}
      onKeyDown={keys}
      onFocus={(event) => {
        release.current?.()
        release.current = followWritingResize(event.currentTarget)
        focus?.()
      }}
      onBlur={() => {
        release.current?.()
        release.current = undefined
      }}
      onChange={(e) => change(e.target.value, e.currentTarget)}
      onCompositionStart={
        emphasis && ((e) => e.currentTarget.parentElement?.setAttribute("data-composing", ""))
      }
      onCompositionEnd={emphasis && ((e) => e.currentTarget.parentElement?.removeAttribute("data-composing"))}
    />
  )
  const peers = id && <SharedCursors id={id} value={value} input={ref} />
  if (!emphasis) return peers ? <>{input}{peers}</> : input
  return (
    <div className={emphasis.length ? "emphasis-input" : undefined}>
      {!!emphasis.length && (
        <div aria-hidden="true" className="emphasis-text">
          <Emphasized text={value} emphasis={emphasis} fixedMetrics />
        </div>
      )}
      {input}
      {peers}
    </div>
  )
}

export function Popup({
  title,
  children,
  close,
  submit,
  button,
  disabled,
  danger = false,
  leading,
  wide = false,
}: {
  title: string
  children: ReactNode
  close?: () => void
  submit?: () => void | Promise<void>
  button?: string
  disabled?: boolean
  danger?: boolean
  leading?: ReactNode
  wide?: boolean
}) {
  const t = useT()
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>()
  const warning = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    // Disabling the submit button can drop focus outside the modal. Restore
    // keyboard dismissal without interrupting a user who moved to another field.
    if (!busy && error && document.activeElement === document.body) warning.current?.focus()
  }, [busy, error])
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!!close && !busy}
      isKeyboardDismissDisabled={!close || busy}
      onOpenChange={(v) => {
        if (!v && !busy) close?.()
      }}
    >
      <Modal.Container size={wide ? "lg" : "md"} placement="center" scroll="inside">
        <Modal.Dialog>
          {close && !busy && <Modal.CloseTrigger aria-label={t("close")} />}
          <Modal.Header style={close ? { paddingInlineEnd: "1.5rem" } : undefined}>
            <Modal.Heading>{title}</Modal.Heading>
          </Modal.Header>
          {submit ? (
            <Form
              className="dialog-form"
              onSubmit={async (e) => {
                e.preventDefault()
                if (disabled || busy) return
                setBusy(true)
                try {
                  await submit()
                } catch (err) {
                  setError(err)
                } finally {
                  setBusy(false)
                }
              }}
            >
              <Modal.Body className="fields">
                {children}
                {!!error && (
                  <p className="popup-error" role="alert" ref={warning} tabIndex={-1}>
                    {failure(t, error)}
                  </p>
                )}
              </Modal.Body>
              <Modal.Footer>
                {leading}
                {close && (
                  <Button variant="tertiary" isDisabled={busy} onPress={close}>
                    {t("cancel")}
                  </Button>
                )}
                <Button type="submit" variant={danger ? "danger" : "primary"} isDisabled={disabled || busy}>
                  {button ?? t("save")}
                </Button>
              </Modal.Footer>
            </Form>
          ) : (
            <Modal.Body className="fields">{children}</Modal.Body>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

// React Aria mounts the table body separately from the scroll container.
// Reveal the selected entry when its cell has layout, including after a resize.
export function revealEntry(cell: HTMLElement | null) {
  const row = cell?.closest("tr")
  const area = cell?.closest(".table__scroll-container")
  if (row && area) return followRow(row, area, area.querySelector("thead"))
}

export function followRow(row: Element, area: Element, header?: Element | null) {
  const observer = new ResizeObserver(() => {
    if (!area.clientHeight) return
    const box = row.getBoundingClientRect()
    const view = area.getBoundingClientRect()
    // Row clientHeight excludes cell borders in WebKit. Compare painted edges
    // and leave space for the sticky header and any horizontal scrollbar.
    const start = view.top + area.clientTop
    const top = start + (header?.getBoundingClientRect().height ?? 0)
    const bottom = start + area.clientHeight
    if (box.top < top || box.height > bottom - top) area.scrollTop += Math.floor(box.top - top)
    else if (box.bottom > bottom) area.scrollTop += Math.ceil(box.bottom - bottom)
  })
  observer.observe(area)
  observer.observe(row)
  if (header) observer.observe(header)
  return () => observer.disconnect()
}

export function PageJump({
  data,
  jump,
  pending = false,
  className = "graph-pages script-map-jump",
}: {
  data: { total: number; offset: number; pageSize: number }
  jump: (offset: number) => void
  pending?: boolean
  className?: string
}) {
  const t = useT()
  const count = Math.ceil(data.total / data.pageSize)
  const current = String(1 + data.offset / data.pageSize)
  const [value, setValue] = useState(current)
  const input = useRef<HTMLInputElement>(null)
  // Keep the input mounted while navigating, including during remote page loads.
  useLayoutEffect(() => {
    setValue(current)
  }, [current, count])
  useLayoutEffect(() => {
    if (count < 2 || pending || value === current) return
    // A hovered tooltip can intercept Escape at document capture.
    function cancel(event: globalThis.KeyboardEvent) {
      if (event.target !== input.current || event.key !== "Escape" || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      setValue(current)
    }
    window.addEventListener("keydown", cancel, true)
    return () => window.removeEventListener("keydown", cancel, true)
  }, [count, current, pending, value])
  const n = Number(value)
  const valid = /^\d+$/.test(value) && n >= 1 && n <= count
  if (count < 2) return null
  return (
    <form
      className={className}
      onSubmit={(e) => {
        e.preventDefault()
        if (pending || !valid) return
        setValue(String(n))
        if (document.activeElement === input.current) input.current?.select()
        jump((n - 1) * data.pageSize)
      }}
    >
      <label>
        {t("spPage")}
        <Input
          ref={input}
          aria-label={t("spPage")}
          inputMode="numeric"
          readOnly={pending}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onFocus={(e) => e.target.select()}
          aria-invalid={!valid}
        />
        / {count}
      </label>
      <Button size="sm" type="submit" variant="secondary" isDisabled={!valid || pending}>
        {t("spOpenPage")}
      </Button>
    </form>
  )
}

export function SelectionMark({
  label,
  checked,
  partial,
  set,
  caption = false,
}: {
  label: string
  checked: boolean
  partial?: boolean
  set: (v: boolean) => void
  caption?: boolean
}) {
  return (
    <Checkbox slot={null} aria-label={label} isSelected={checked} isIndeterminate={partial} onChange={set}>
      <Checkbox.Content>
        <Checkbox.Control>
          <Checkbox.Indicator />
        </Checkbox.Control>
        {caption && (
          <Label className="pg-clip" title={label}>
            {label}
          </Label>
        )}
      </Checkbox.Content>
    </Checkbox>
  )
}
