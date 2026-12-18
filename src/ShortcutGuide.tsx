import { useRef, useState } from "react"
import { Kbd, Modal, SearchField } from "@heroui/react"
import { Compass, FileText, Keyboard, PenLine, TextCursorInput, type LucideIcon } from "lucide-react"
import { desktop } from "./api"
import { dualShortcut } from "./DualRow"
import { useT, type Key } from "./i18n"
import { accelerator, keys, mac } from "./shortcuts"
import { destinations } from "./WritingKeySettings"
import { paragraphKinds, identifyKeys, type WritingKeys } from "./writingKeys"
import "./shortcut-guide.css"

type Row = [Key, string, Key?]
type Group = [Key, LucideIcon, Row[]]

const groups: Group[] = [
  [
    "navWrite",
    PenLine,
    [
      ["enterHint", "Enter"],
      ["lineHint", mac ? "⇧Enter" : "Shift Enter"],
      ["wcPrompt", keys.wcPrompt],
      ["spkQuick", "F2"],
      ["dualTitle", dualShortcut],
      ["bold", accelerator("B")],
      ["italic", accelerator("I")],
      ["underline", accelerator("U")],
      ["cbBeats", accelerator("Enter", "Shift")],
      ["altTitle", keys.altTitle],
    ],
  ],
  [
    "pgRange",
    TextCursorInput,
    [
      ["tabHint", "Tab"],
      ["block", accelerator("1–4")],
      ["stBar", mac ? "⌥F10" : "Alt F10"],
      ["pasteScript", keys.pasteScript],
      ["pgSelect", mac ? "⌥⇧↑ / ↓" : "Alt Shift ↑ / ↓"],
      ["pgMove", mac ? "⌥↑ / ↓" : "Alt ↑ / ↓"],
      ["cutRemove", keys.cutRemove],
      ["cutTitle", keys.cutTitle],
      ["bdTagLine", keys.bdTagLine],
      ["noteAdd", keys.noteAdd],
    ],
  ],
  [
    "view",
    Compass,
    [
      ["navPalette", keys.navPalette],
      ["navCommands", keys.navCommands],
      ["navBack", keys.navBack],
      ["navForward", keys.navForward],
      ["navBookmarkHere", keys.navBookmarkHere],
      ["refToggle", keys.refToggle],
      ["refAlongside", keys.navPalette + " → " + keys.current],
      ["shortcutOutline", keys.showOutline],
      ["dock", keys.dock],
    ],
  ],
  [
    "ibProject",
    FileText,
    [
      ["save", keys.save],
      ["undo", keys.undo],
      ["redo", keys.redo],
      ["projectSearch", keys.search + " / " + accelerator("F")],
      ["replace", keys.replace],
      ["current", keys.current],
      ["spPages", keys.spPages],
      ...(desktop
        ? ([
            ["settings", keys.settings],
            ["quitApp", keys.quitApp],
          ] as Row[])
        : []),
    ],
  ],
]

function plain(value: string) {
  return value.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "")
}

function tokens(value: string) {
  return plain(value)
    .replaceAll("⌘", " cmd ")
    .replaceAll("⌃", " ctrl ")
    .replaceAll("⌥", " alt ")
    .replaceAll("⇧", " shift ")
    .replace(/\b(command|meta)\b/g, "cmd")
    .replace(/\b(control|strg)\b/g, "ctrl")
    .replace(/\b(option|opt)\b/g, "alt")
    .replaceAll("1–4", "1 2 3 4")
    .split(/[\s+]+/)
    .filter(Boolean)
}

export function ShortcutGuide({ close, writingKeys }: { close: () => void; writingKeys: WritingKeys }) {
  const t = useT()
  const [query, search] = useState("")
  const scroll = useRef<HTMLDivElement>(null)
  const terms = tokens(query)
  function describe([label, , kind]: Row) {
    return kind ? t(kind) + " → " + t(label) : t(label)
  }
  function rowsFor(rows: Row[]) {
    if (identifyKeys(writingKeys) === "plotema") return rows
    return rows.flatMap<Row>((row) => {
      const stroke = row[0] === "enterHint" ? "enter" : row[0] === "tabHint" ? "tab" : undefined
      if (!stroke) return [row]
      return paragraphKinds.map((kind): Row => [destinations[writingKeys[kind][stroke]], row[1], kind])
    })
  }
  const results = groups
    .map(([heading, Icon, items]) => ({
      heading,
      Icon,
      rows: rowsFor(items).filter((row) => {
        const words = plain(t(heading) + " " + describe(row))
        const buttons = tokens(row[1])
        return terms.every(
          (term) =>
            buttons.includes(term) || ((terms.length === 1 || term.length > 1) && words.includes(term)),
        )
      }),
    }))
    .filter((section) => section.rows.length)
  const total = results.reduce((sum, section) => sum + section.rows.length, 0)

  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <Modal.Container size="lg" className="shortcut-container" placement="center" scroll="inside">
        <Modal.Dialog className="shortcut-guide" aria-label={t("shortcuts")}>
          <Modal.CloseTrigger aria-label={t("close")} />
          <Modal.Header>
            <Modal.Heading>
              <Keyboard size={19} />
              {t("shortcuts")}
            </Modal.Heading>
            <SearchField
              autoFocus
              value={query}
              onChange={(text) => {
                search(text)
                scroll.current?.scrollTo(0, 0)
              }}
              aria-label={t("shortcutSearch")}
            >
              <SearchField.Group>
                <SearchField.SearchIcon />
                <SearchField.Input placeholder={t("shortcutSearch")} />
                <SearchField.ClearButton aria-label={t("clear")} />
              </SearchField.Group>
            </SearchField>
          </Modal.Header>
          <Modal.Body ref={scroll} className="shortcut-results" tabIndex={0}>
            {results.map(({ heading, Icon, rows }) => (
              <section key={heading}>
                <h3>
                  <Icon size={15} />
                  {t(heading)}
                </h3>
                <dl>
                  {rows.map((row) => (
                    <div key={row.join("/")}>
                      <dt>{describe(row)}</dt>
                      <dd>
                        <Kbd>{row[1]}</Kbd>
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
            {!total && <p role="status">{t("noResults")}</p>}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
