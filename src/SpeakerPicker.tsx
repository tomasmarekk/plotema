import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { Button, Header, Input, Label, ListBox, Menu, Popover, Select, TextField } from "@heroui/react"
import { ArrowUpRight, Check, ChevronDown, Plus, Search } from "lucide-react"
import type { Character, Scene } from "./model"
import type { SpeechRange } from "./dualDialogue"
import { useT } from "./i18n"
import { matchSpeakers, speakerRoster, type SpeakerGroup } from "./speakerModel"
import "./speaker-picker.css"

type Props = {
  scene: Scene
  index: number
  cast: ReadonlyMap<string, Character>
  anchor: HTMLElement
  cancel: () => void
  choose: (speaker: string) => void
  create?: (initialName: string) => void
} & (
  | { pending: true; paired?: never; extend?: never; profile?: never; scope?: never }
  | {
      pending?: false
      paired: boolean
      scope?: { speech: SpeechRange; whole: boolean; set: (whole: boolean) => void }
      extend: (value?: string) => void
      profile: (person: Character) => void
    }
)

const pageSize = 32
const sections: SpeakerGroup[] = ["spkRecent", "sceneCast", "spkOther"]

export function SpeakerPicker({
  scene,
  index,
  cast,
  anchor,
  cancel,
  choose,
  paired,
  scope,
  extend,
  create,
  profile,
  pending,
}: Props) {
  const t = useT()
  const triggerRef = useMemo(() => ({ current: anchor }), [anchor])
  const input = useRef<HTMLInputElement>(null)
  const pane = useRef<HTMLDivElement>(null)
  const [query, search] = useState("")
  const [limit, more] = useState(pageSize)
  const [cursor, move] = useState(0)
  const affected = useMemo(() => {
    if (!scope?.whole) return
    const { start, end } = scope.speech
    let pickups = 0,
      approvals = 0
    for (let i = start; i < end; i++) {
      const b = scene.blocks[i]
      if (b.kind !== "dialogue") continue
      if (b.meta?.voice === "recorded") pickups++
      if (
        (b.meta?.status ?? scene.status) === "final" ||
        Object.values(b.meta?.translations ?? {}).some((v) => v.status === "final")
      )
        approvals++
    }
    return { pickups, approvals }
  }, [scene, scope?.speech, scope?.whole])
  const current = pending ? undefined : cast.get(scene.blocks[index].speaker)
  const extension = scene.blocks[index].cueExtension
  const placements = new Map([
    ["none", t("ceNone")],
    ["(V.O.)", t("ceVO")],
    ["(O.S.)", t("ceOS")],
    ["(O.C.)", t("ceOC")],
    ["(ON PHONE)", t("cePhone")],
    ["(ON RADIO)", t("ceRadio")],
    ["(FILTERED)", t("ceFiltered")],
    ["(PRE-LAP)", t("cePre")],
  ])
  // Keep the notation of an imported cue, including multiple extensions.
  if (extension && !placements.has(extension)) placements.set(extension, extension)
  const roster = useMemo(() => {
    const rows = speakerRoster(scene, index, cast)
    if (pending) {
      const suggested = rows.findIndex((r) => r.person.id === scene.blocks[index].speaker)
      if (suggested >= 0) {
        const [row] = rows.splice(suggested, 1)
        rows.unshift({ ...row, group: "sgSuggestions" })
      }
    }
    return rows
  }, [scene, index, cast, pending])
  const results = useMemo(() => matchSpeakers(roster, query), [roster, query])
  const rows = results.slice(0, limit)
  const name = query.trim()
  // Action keys use punctuation outside the project's identifier alphabet.
  const ids = rows.map((r) => r.person.id)
  if (results.length > rows.length) ids.push(">")
  if (create) ids.push("+")
  if (!create || pending) ids.push(":")
  if (current && profile) ids.push("!")
  const active = ids[Math.min(cursor, ids.length - 1)]
  const candidate = cast.get(active)
  const announce =
    candidate?.name ??
    (active === ">"
      ? t("spkMore")
      : active === ":"
        ? t("psNone")
        : active === "+"
          ? t("newCharacter")
          : t("openProfile"))
  useLayoutEffect(() => {
    pane.current?.querySelector('[data-cursor="true"]')?.scrollIntoView({ block: "nearest" })
  }, [active, query])
  function run(id: string) {
    if (id === ">") {
      move(rows.length)
      more((n) => n + pageSize)
      // The menu restores its own item focus at the end of a press.
      requestAnimationFrame(() => input.current?.focus({ preventScroll: true }))
    } else if (id === "+") create?.(name)
    else if (id === ":") choose("")
    else if (id === "!" && current && profile) profile(current)
    else if (cast.has(id)) choose(id)
  }
  function key(e: KeyboardEvent<HTMLInputElement>) {
    if (
      e.nativeEvent.isComposing ||
      e.nativeEvent.keyCode === 229 ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey
    )
      return
    if (e.key === "ArrowDown") move((cursor + 1) % ids.length)
    else if (e.key === "ArrowUp") move((cursor + ids.length - 1) % ids.length)
    else if (e.key === "Enter") run(active)
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  function option(row: (typeof rows)[number]) {
    const { person, duplicate } = row
    const extra = [duplicate ? person.id : undefined, person.profile?.aliases].filter(Boolean).join(" · ")
    return (
      <Menu.Item
        id={person.id}
        key={person.id}
        textValue={person.name}
        aria-label={duplicate ? person.name + " · " + person.id : person.name}
        data-cursor={active === person.id}
        className="speaker-match"
      >
        <i aria-hidden style={{ backgroundColor: person.color }} />
        <span>
          <strong>{person.name}</strong>
          {extra && (
            <small className="ellipsis" title={extra}>
              {extra}
            </small>
          )}
        </span>
        {person === current && <Check size={15} />}
      </Menu.Item>
    )
  }
  return (
    <Popover.Content
      isOpen
      triggerRef={triggerRef}
      onOpenChange={(v) => {
        if (!v) cancel()
      }}
      placement="bottom"
      offset={4}
      className="speaker-popover"
    >
      <Popover.Dialog className="speaker-dialog" aria-label={t("spkQuick")}>
        <div
          className="speaker-panel"
          onKeyDownCapture={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
              e.stopPropagation()
            } else if (e.key === "Escape" && e.currentTarget.contains(e.target as Node)) {
              e.preventDefault()
              e.stopPropagation()
              cancel()
            }
          }}
        >
          {scope && (
            <div className="speaker-scope">
              <div role="group" aria-label={t("spkQuick")}>
                {[false, true].map((whole) => (
                  <Button
                    key={String(whole)}
                    size="sm"
                    variant="ghost"
                    aria-pressed={scope.whole === whole}
                    onPress={() => {
                      scope.set(whole)
                      input.current?.focus({ preventScroll: true })
                    }}
                  >
                    {whole ? t("spkWhole") + " · " + scope.speech.count : t("line") + " " + (index + 1)}
                  </Button>
                ))}
              </div>
              {affected && (
                <small role="status">
                  {t("spkScopeSummary")
                    .replace("{from}", String(scope.speech.start + 1))
                    .replace("{to}", String(scope.speech.end))
                    .replace("{review}", String(affected.approvals))
                    .replace("{pickup}", String(affected.pickups))}
                </small>
              )}
            </div>
          )}
          <TextField
            autoFocus
            fullWidth
            className="speaker-search"
            aria-label={t("spkFind")}
            value={query}
            onChange={(value) => {
              search(value)
              more(pageSize)
              move(0)
            }}
          >
            <Search size={15} />
            <Input
              ref={input}
              autoComplete="off"
              title={t("spkFind")}
              placeholder={t("name") + " · " + t("castAliases") + " · ID"}
              onKeyDown={key}
            />
          </TextField>
          <div className="speaker-scroll" ref={pane}>
            {!rows.length && name && <p>{t("noResults")}</p>}
            <Menu aria-label={t("speaker")} onAction={(id) => run(String(id))}>
              {name
                ? rows.map(option)
                : (pending ? (["sgSuggestions", ...sections] as const) : sections).map((section) => {
                    const batch = rows.filter((r) => r.group === section)
                    return batch.length > 0 ? (
                      <Menu.Section key={section} aria-label={t(section)}>
                        <Header>{t(section)}</Header>
                        {batch.map(option)}
                      </Menu.Section>
                    ) : null
                  })}
              {results.length > rows.length && (
                <Menu.Item id=">" data-cursor={active === ">"} textValue={t("spkMore")}>
                  <ChevronDown size={15} />
                  {t("spkMore")}
                </Menu.Item>
              )}
              {create && (
                <Menu.Item
                  id="+"
                  className="speaker-new"
                  data-cursor={active === "+"}
                  aria-label={t("newCharacter")}
                  textValue={t("newCharacter")}
                >
                  <Plus size={15} />
                  {t("newCharacter")}
                  {name && <small className="ellipsis">{name}</small>}
                </Menu.Item>
              )}
              {(!create || pending) && (
                <Menu.Item id=":" data-cursor={active === ":"} textValue={t("psNone")}>
                  {t("psNone")}
                </Menu.Item>
              )}
              {current && profile && (
                <Menu.Item id="!" data-cursor={active === "!"} textValue={t("openProfile")}>
                  <ArrowUpRight size={15} />
                  <span className="ellipsis">
                    {t("openProfile")} · {current.name}
                  </span>
                </Menu.Item>
              )}
            </Menu>
          </div>
          {!pending && (current || extension) && (
            <div className="speaker-delivery">
              <Select
                fullWidth
                value={extension ?? "none"}
                onChange={(id) => {
                  if (id !== null) extend(id === "none" ? undefined : String(id))
                }}
              >
                <Label>{t("ceLabel")}</Label>
                <Select.Trigger>
                  <Select.Value className="ellipsis" />
                  <Select.Indicator>
                    <ChevronDown size={14} />
                  </Select.Indicator>
                </Select.Trigger>
                <Select.Popover className="speaker-placements">
                  <ListBox>
                    {Array.from(placements, ([id, label]) => (
                      <ListBox.Item key={id} id={id} textValue={label}>
                        <span>{label}</span>
                        {id !== "none" && id !== label && <small>{id}</small>}
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
              {paired && <small>{t("cePaired")}</small>}
            </div>
          )}
          <small className="speaker-hint">{t("spkHint")}</small>
          <span className="speaker-announcement" role="status">
            {announce}
          </span>
        </div>
      </Popover.Dialog>
    </Popover.Content>
  )
}
