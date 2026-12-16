import { useState, useRef, useEffect } from "react"
import { Button, Modal, Spinner, TextArea } from "@heroui/react"
import { ArrowLeft, ArrowRight, FileSpreadsheet, Table2, TriangleAlert } from "lucide-react"
import { call, desktop, type Failure } from "./api"
import { fileBase64 } from "./media"
import { failure, useT } from "./i18n"
import { Icon, Picker, Popup } from "./ui"
import {
  legal,
  message,
  sample,
  setup,
  type Format,
  type Source,
  type Review,
  type Grid,
  type Setup,
} from "./sheetModel"
import type { Project } from "./model"
import { SheetGrid } from "./SheetGrid"
import { SheetResult } from "./SheetResult"
import { useLargePaste } from "./useLargePaste"
import "./sheetImport.css"

type Props = {
  file?: File
  close: () => void
  save: (project: Project) => Promise<void>
  comparing?: boolean
}
const limit = 8 * 1024 * 1024

export default function SheetImport({ file, close, save, comparing }: Props) {
  const t = useT()
  const [title, rename] = useState(file?.name.replace(/\.[^.]*$/, "").slice(0, 240) || t("newProject"))
  const [paste, write] = useState("")
  const [fmt, choose] = useState<Format>(
    file?.name.match(/\.xlsx$/i) ? "xlsx" : file?.name.match(/\.tsv$/i) ? "tab" : "auto",
  )
  const [source, remember] = useState<Source>()
  const [grid, setGrid] = useState<Grid>()
  const [draft, setDraft] = useState<Setup>()
  const [review, check] = useState<Review>()
  const [busy, wait] = useState(false)
  const [error, warn] = useState("")
  const writeTable = (value: string) => {
    write(value)
    warn("")
  }
  const pasteInput = useLargePaste(writeTable, limit, () => warn(t("siLimit")))
  const [discard, confirm] = useState<{ run: () => void }>()
  const lock = useRef(false)
  const valid = !!title.trim() && draft && legal(draft)
  const ready = review?.project
  const formats = { auto: t("siAuto"), tab: t("siTab"), comma: t("siComma"), semicolon: t("siSemi") }
  async function run(task: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    wait(true)
    warn("")
    try {
      await task()
    } catch (e) {
      const err = e as Failure
      warn(message(t, err?.message) || failure(t, e))
    } finally {
      lock.current = false
      wait(false)
    }
  }
  async function load(data: Source) {
    const value = await call<Grid>("sheetRead", data)
    dirty.current = false
    setGrid(value)
    remember({ ...data, format: value.format, sheet: value.sheet })
    setDraft(setup(value))
    check(undefined)
  }
  function reset(fn: () => void) {
    if (lock.current) return
    if (draft?.edits.size || dirty.current) confirm({ run: fn })
    else fn()
  }
  const dirty = useRef(false)
  const back = () => {
    if (lock.current) return
    if (ready) {
      check(undefined)
      warn("")
      return
    }
    if (grid)
      reset(() => {
        check(undefined)
        setGrid(undefined)
        setDraft(undefined)
        warn("")
      })
    else close()
  }
  function update(changed: Setup) {
    dirty.current = true
    check(undefined)
    warn("")
    setDraft(changed)
  }
  function advance() {
    if (ready) return void run(() => save(ready))
    if (draft && source) {
      if (!valid) return
      void run(async () => {
        const report = await call<Review>("sheetBuild", {
          source,
          title: title.trim(),
          header: draft.header,
          columns: draft.links,
          edits: [...draft.edits.values()],
          linear: draft.linear,
          fillDown: draft.fillDown,
        })
        check(report)
      })
    }
  }
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  if (!grid || !draft || !source)
    return (
      <Popup
        title={t(file ? "siImport" : "siPaste")}
        close={close}
        disabled={!file && !paste.trim()}
        button={t("siColumns")}
        submit={async () => {
          const blob = file ?? new Blob([paste])
          if (blob.size > limit) {
            warn(t("siLimit"))
            return
          }
          warn("")
          try {
            const data = await fileBase64(blob)
            if (mounted.current) await load({ format: fmt, data })
          } catch (e) {
            warn(message(t, (e as Failure)?.message) || failure(t, e))
          }
        }}
      >
        {file ? (
          <div className="row">
            <FileSpreadsheet size={16} />
            <strong className="ellipsis">{file.name}</strong>
          </div>
        ) : (
          <>
            <TextArea
              ref={pasteInput}
              rows={8}
              spellCheck={false}
              aria-label={t("siPaste")}
              placeholder={"Scene\tSpeaker\tText"}
              value={paste}
              onChange={(e) => writeTable(e.target.value)}
            />
            <Button
              type="button"
              variant="secondary"
              isDisabled={!!paste}
              onPress={() => {
                write(sample)
                rename("The crossing")
              }}
            >
              {t("siSample")}
            </Button>
          </>
        )}
        {fmt !== "xlsx" && (
          <Picker
            label={t("siDelimiter")}
            options={formats}
            value={fmt}
            change={(v) => choose(v as Format)}
          />
        )}
        <small>{t("siStart")}</small>
        {!desktop && <small>{t("siServer")}</small>}
        {error && <p role="alert">{error}</p>}
      </Popup>
    )
  const step = ready ? (comparing ? "compare" : "create") : "siCheck"
  return (
    <Modal.Backdrop
      isOpen
      isKeyboardDismissDisabled={busy || !!discard}
      onOpenChange={(v) => {
        if (!v) back()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog aria-label={t("siImport")} className="si-desk">
          <header className="si-top row">
            <Icon label={t("back")} run={back} disabled={busy}>
              <ArrowLeft />
            </Icon>
            <Table2 size={17} className="si-glyph" />
            <strong>{t("siImport")}</strong>
            <span className="si-path ellipsis">
              {file?.name ?? t("siPaste")}
              {source.sheet ? " / " + source.sheet : ""}
            </span>
            <span className="spacer" />
            <span className="si-steps row">
              <span aria-current={!ready ? "step" : undefined}>1 · {t("siColumns")}</span>
              <ArrowRight size={12} />
              <span aria-current={ready ? "step" : undefined}>2 · {t("dvPreview")}</span>
            </span>
            <Button size="sm" isDisabled={!!busy || !valid || !grid.rows.length} onPress={advance}>
              {busy && <Spinner size="sm" />}
              {t(step)}
              <ArrowRight size={15} />
            </Button>
          </header>
          {error && (
            <div role="alert" className="si-warning row">
              <TriangleAlert size={16} />
              {error}
            </div>
          )}
          <div className="si-body" inert={busy}>
            {ready ? (
              <SheetResult
                project={ready}
                review={review}
                grid={grid}
                draft={draft}
                back={back}
                comparing={comparing}
              />
            ) : (
              <SheetGrid
                key={grid.sheet ?? grid.format}
                grid={grid}
                setup={draft}
                change={update}
                title={title}
                rename={(v) => {
                  rename(v)
                  warn("")
                }}
                review={review}
                sourceOptions={
                  source.sheet ? (
                    <Picker
                      label={t("siSheet")}
                      options={Object.fromEntries(grid.sheets.map((s, i) => ["s" + i, s]))}
                      value={"s" + grid.sheets.indexOf(source.sheet)}
                      change={(s) =>
                        reset(
                          () => void run(() => load({ ...source, sheet: grid.sheets[Number(s.slice(1))] })),
                        )
                      }
                    />
                  ) : (
                    <Picker
                      label={t("siDelimiter")}
                      options={formats}
                      value={source.format}
                      change={(s) => reset(() => void run(() => load({ ...source, format: s as Format })))}
                    />
                  )
                }
                setHeader={(n) =>
                  reset(() => {
                    dirty.current = false
                    setDraft(setup(grid, n))
                    check(undefined)
                    warn("")
                  })
                }
              />
            )}
          </div>
          {discard && (
            <Popup
              title={t("siReset")}
              button={t("recDrop")}
              close={() => confirm(undefined)}
              submit={() => {
                confirm(undefined)
                discard.run()
              }}
              danger
            >
              <p>{t("siDiscard")}</p>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
