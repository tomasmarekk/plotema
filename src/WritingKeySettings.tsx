import { useState } from "react"
import { Button, Kbd, ListBox, Select } from "@heroui/react"
import { Check, ChevronDown, Clapperboard, FileText, Keyboard, MessagesSquare } from "lucide-react"
import { useT, type Translate } from "./i18n"
import { Popup, SelectionMark } from "./ui"
import type { Kind } from "./model"
import {
  choicesFor,
  identifyKeys,
  keyProfiles,
  paragraphKinds,
  type Next,
  type WritingKeys,
  type Profile,
} from "./writingKeys"
import "./writingKeys.css"

export const destinations = {
  action: "action",
  reply: "wkReply",
  speaker: "speaker",
  same: "ehSame",
  direction: "wkDirection",
  transition: "transition",
  cycle: "wkCycle",
  focus: "wkFocus",
} as const

function label(t: Translate, profile?: Profile) {
  if (profile === "plotema") return "Plotema"
  return t(profile === "screenplay" ? "spEdition" : profile === "conversation" ? "conversation" : "wcCustom")
}

const icons = {
  plotema: FileText,
  screenplay: Clapperboard,
  conversation: MessagesSquare,
}

export function KeyHints({ keys, kind, open }: { keys: WritingKeys; kind: Kind; open: () => void }) {
  const t = useT()
  return (
    <div className="wk-strip">
      <Button size="sm" variant="ghost" onPress={open} aria-label={t("wkTitle")}>
        <Keyboard size={14} />
        <span className="ellipsis">{t(kind)}</span>
        <Kbd>Enter</Kbd>
        <span className="ellipsis">{t(destinations[keys[kind].enter])}</span>
        <Kbd>Tab</Kbd>
        <span className="ellipsis">{t(destinations[keys[kind].tab])}</span>
      </Button>
    </div>
  )
}

type Values = { writingKeys: WritingKeys; keyHints: boolean }
type Props = Values & { save: (values: Values) => void }

export function WritingKeyButton(props: Props) {
  const t = useT()
  const [open, show] = useState(false)
  return (
    <>
      <Button className="wk-open" variant="tertiary" onPress={() => show(true)}>
        <Keyboard size={16} />
        {t("wkTitle")}
        <span className="spacer" />
        <small>{label(t, identifyKeys(props.writingKeys))}</small>
      </Button>
      {open && <WritingKeySettings {...props} close={() => show(false)} />}
    </>
  )
}

export function WritingKeySettings({ writingKeys, keyHints, save, close }: Props & { close: () => void }) {
  const t = useT()
  const [keys, set] = useState(writingKeys)
  const [hints, show] = useState(keyHints)
  const selected = identifyKeys(keys)
  return (
    <Popup
      wide
      title={t("wkTitle")}
      close={close}
      submit={() => {
        save({ writingKeys: keys, keyHints: hints })
        close()
      }}
    >
      <div className="wk-settings">
        <div className="wk-presets">
          {(Object.keys(keyProfiles) as Profile[]).map((id) => {
            const Glyph = icons[id]
            return (
              <Button
                key={id}
                variant="tertiary"
                aria-pressed={selected === id}
                onPress={() => set(keyProfiles[id])}
              >
                <Glyph size={16} />
                <span>{label(t, id)}</span>
                {selected === id && <Check size={14} />}
              </Button>
            )
          })}
        </div>
        <p>{t("wkHint")}</p>
        <div className="wk-table">
          <div className="wk-row wk-head" aria-hidden>
            <span>{t("block")}</span>
            <span>Enter</span>
            <span>Tab</span>
          </div>
          {paragraphKinds.map((kind) => (
            <div key={kind} className="wk-row">
              <strong>{t(kind)}</strong>
              {(["enter", "tab"] as const).map((key) => {
                const name = key === "enter" ? "Enter" : "Tab"
                return (
                  <div className="wk-cell" key={key}>
                    <small aria-hidden>{name}</small>
                    <Select
                      fullWidth
                      aria-label={t(kind) + " · " + name}
                      value={keys[kind][key]}
                      onChange={(value) => {
                        if (value !== null)
                          set({
                            ...keys,
                            [kind]: { ...keys[kind], [key]: value as Next },
                          })
                      }}
                    >
                      <Select.Trigger>
                        <Select.Value />
                        <Select.Indicator>
                          <ChevronDown size={15} />
                        </Select.Indicator>
                      </Select.Trigger>
                      <Select.Popover>
                        <ListBox>
                          {choicesFor(kind, key).map((item) => (
                            <ListBox.Item key={item} id={item} textValue={t(destinations[item])}>
                              {t(destinations[item])}
                              <ListBox.ItemIndicator />
                            </ListBox.Item>
                          ))}
                        </ListBox>
                      </Select.Popover>
                    </Select>
                  </div>
                )
              })}
            </div>
          ))}
        </div>
        {(keys.dialogue.tab === "direction" || keys.dialogue.enter === "direction") && (
          <p>{t("wkDirectionHint")}</p>
        )}
        <SelectionMark caption checked={hints} set={show} label={t("wkShow")} />
      </div>
    </Popup>
  )
}
