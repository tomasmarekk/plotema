import { useId, useState } from "react"
import { Button, Checkbox, Label, SearchField, Spinner, Tabs } from "@heroui/react"
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react"
import { failure, useT } from "./i18n"
import { maxReads, type QueueLine, type RecordingIndex } from "./recordingModel"
import { useRecordingQueue } from "./recordingQueue"
import { RecordingStatus } from "./ScriptLineFilters"
import { SceneLookup, type SceneRow } from "./SceneLookup"
import { Icon, Picker, Popup } from "./ui"

const pageSize = 25

type Props = {
  source: string | RecordingIndex
  revision: number
  speaker: string
  name: string
  locale: string
  existing: Set<string>
  count: number
  append: (lineIds: string[]) => Promise<void>
  close: () => void
}

export function RecordingLines({
  source,
  revision,
  speaker,
  name,
  locale,
  existing,
  count,
  append,
  close,
}: Props) {
  const t = useT()
  const [offset, move] = useState(0)
  const [query, search] = useState("")
  const [voice, status] = useState("all")
  const triggerId = useId()
  const [scene, scope] = useState<SceneRow>()
  const [choosing, choose] = useState(false)
  const [lookupError, fail] = useState<unknown>()
  const sceneName = scene ? scene.position + 1 + " · " + scene.title : t("recAll")
  function filterScene(next?: SceneRow) {
    scope(next)
    move(0)
    choose(false)
  }
  const [review, inspect] = useState(false)
  const [start, turn] = useState(0)
  const [busy, wait] = useState(false)
  // Keep the user's insertion order across pages. Only IDs go back into the
  // source request. The shortened previews are never used as script text.
  const [picks, select] = useState(() => new Map<string, QueueLine>())
  const { batch, error } = useRecordingQueue(source, revision, {
    speaker,
    locale,
    sceneId: scene?.id,
    query,
    offset,
    limit: pageSize,
    voice: !locale && voice !== "all" ? voice : undefined,
  })
  const index = review
    ? Math.min(start, Math.max(0, Math.ceil(picks.size / pageSize) - 1) * pageSize)
    : offset
  const page = review
    ? Array.from(picks.entries()).slice(index, index + pageSize)
    : (batch?.lineIds.map((id, i) => [id, batch.rows[i]] as const) ?? [])
  const total = review ? picks.size : (batch?.total ?? 0)
  const end = index + page.length
  const change = review ? turn : move
  const remaining = maxReads - count - picks.size
  const available = page.filter(([key]) => !existing.has(key))
  const checked = available.filter(([key]) => picks.has(key)).length
  const full = available.length > 0 && checked === available.length
  function toggle(rows: typeof page, on: boolean) {
    select((current) => {
      const next = new Map(current)
      for (const [key, row] of rows) {
        if (existing.has(key)) continue
        if (on) next.set(key, row)
        else next.delete(key)
      }
      return next.size + count > maxReads ? current : next
    })
  }
  return (
    <Popup
      wide
      title={t("recSource")}
      close={close}
      disabled={!picks.size || busy}
      button={t("add") + " · " + picks.size}
      submit={async () => {
        wait(true)
        try {
          await append(Array.from(picks.keys()))
        } finally {
          wait(false)
        }
      }}
    >
      <div className="rec-append" inert={busy}>
        <div className="row spread">
          <strong className="ellipsis">{name}</strong>
          <small>{locale || t("locOriginal")}</small>
        </div>
        <Tabs
          selectedKey={review ? "selected" : "all"}
          onSelectionChange={(key) => {
            inspect(key === "selected")
            turn(0)
          }}
        >
          <Tabs.ListContainer>
            <Tabs.List aria-label={t("recSource")}>
              <Tabs.Tab id="all">
                {t("readAll")}
                <Tabs.Indicator />
              </Tabs.Tab>
              <Tabs.Tab id="selected">
                {t("selection")} · {picks.size}
                <Tabs.Indicator />
              </Tabs.Tab>
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
        {!review && (
          <div className="rec-append-find">
            <SearchField
              aria-label={t(locale ? "pgSearchPair" : "findQuery")}
              value={query}
              onChange={(value) => {
                search(value)
                move(0)
              }}
              onSubmit={() => move(0)}
            >
              <SearchField.Group>
                <SearchField.SearchIcon />
                <SearchField.Input placeholder={t(locale ? "pgSearchPair" : "findQuery")} maxLength={160} />
                <SearchField.ClearButton aria-label={t("clear")} />
              </SearchField.Group>
            </SearchField>
            <div className="rec-append-scene">
              <Label htmlFor={triggerId}>{t("bdFilter")}</Label>
              <Button
                id={triggerId}
                fullWidth
                variant="secondary"
                aria-label={t("bdFilter") + " · " + sceneName}
                aria-haspopup="dialog"
                onPress={() => {
                  fail(undefined)
                  choose(true)
                }}
              >
                <span className="ellipsis" dir="auto">{sceneName}</span>
                <ChevronDown size={14} />
              </Button>
            </div>
            {!locale && (
              <Picker
                label={t("pgTake")}
                value={voice}
                options={{
                  all: t("all"),
                  pending: t("pending"),
                  recorded: t("recorded"),
                  pickup: t("pickup"),
                }}
                change={(value) => {
                  status(value)
                  move(0)
                }}
              />
            )}
          </div>
        )}
        {!review && !!batch?.unapproved && (
          <small>
            {t("pgRecSkipped")} · {batch.unapproved}
          </small>
        )}
        {(!remaining || (!full && !review && available.length - checked > remaining)) && (
          <small role="status">{t("recLength")}</small>
        )}
        <div className="row spread wrap rec-append-bar">
          {!review && (
            <Checkbox
              slot={null}
              isDisabled={!available.length || (!full && available.length - checked > remaining)}
              isSelected={full}
              isIndeterminate={checked > 0 && !full}
              onChange={(on) => toggle(available, on)}
            >
              <Checkbox.Content>
                <Checkbox.Control>
                  <Checkbox.Indicator />
                </Checkbox.Control>
                <Label>{t("axPage")}</Label>
              </Checkbox.Content>
            </Checkbox>
          )}
          <div className="row rec-append-pages">
            <span aria-live="polite">{total ? index + 1 + "–" + end + " / " + total : ""}</span>
            <Icon label={t("pgLocPrev")} disabled={!index} run={() => change(Math.max(0, index - pageSize))}>
              <ChevronLeft />
            </Icon>
            <Icon label={t("pgLocNext")} disabled={end >= total} run={() => change(end)}>
              <ChevronRight />
            </Icon>
          </div>
        </div>
        <div className="rec-append-rows" key={JSON.stringify([review, index, query, voice, scene?.id])}>
          {!review && error ? (
            <p role="alert">{failure(t, error)}</p>
          ) : !review && !batch ? (
            <Spinner aria-label={t("loading")} />
          ) : !page.length ? (
            <p>{t("noResults")}</p>
          ) : (
            page.map(([key, row]) => {
              const used = existing.has(key)
              const chosen = picks.has(key)
              return (
                <Checkbox
                  slot={null}
                  key={key}
                  className="rec-append-line"
                  aria-label={t("scene") + " " + row.scene + " · " + row.text}
                  isSelected={used || chosen}
                  isDisabled={used || (!remaining && !chosen)}
                  onChange={(on) => toggle([[key, row]], on)}
                >
                  <Checkbox.Content>
                    <Checkbox.Control>
                      <Checkbox.Indicator />
                    </Checkbox.Control>
                    <Label>
                      <small>
                        {t("scene")} {row.scene}
                        {used && " · " + t("recOrder")}
                      </small>
                      <span dir="auto">{row.text}</span>
                    </Label>
                    {!locale && <RecordingStatus voice={row.voice} />}
                  </Checkbox.Content>
                </Checkbox>
              )
            })
          )}
        </div>
      </div>
      {choosing && (
        <Popup title={t("bdFilter")} close={() => choose(false)}>
          <Button variant="secondary" onPress={() => filterScene()}>
            {t("recAll")}
          </Button>
          {lookupError ? (
            <p role="alert">{failure(t, lookupError)}</p>
          ) : (
            <div className="pg-order">
              <SceneLookup
                key={revision}
                {...(typeof source === "string" ? { id: source } : { scenes: source.scenes })}
                revision={revision}
                start={scene?.id}
                selected={scene?.id}
                skipOmitted
                showCount
                label={t("bdFilter")}
                fail={fail}
                pick={filterScene}
              />
            </div>
          )}
        </Popup>
      )}
    </Popup>
  )
}
