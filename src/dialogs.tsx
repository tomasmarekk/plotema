import { lazy, Suspense, useMemo, useState } from "react"
import { keys } from "./shortcuts"
import { keyProfiles, type WritingKeys } from "./writingKeys"
import { WritingKeyButton } from "./WritingKeySettings"
import { anchoredNames } from "./beatAnchors"
import "./writing-options.css"
import {
  Button,
  Spinner,
  ColorSwatchPicker,
  Checkbox,
  Label,
  Link,
  ComboBox,
  ListBox,
} from "@heroui/react"
import { Trash2, ChevronDown, Route, BetweenVerticalStart, GitFork, ListChecks } from "lucide-react"
import type { CheckDraft } from "./TestImpact"
import { sharedReplies } from "./sceneInsert"
import { withChoice } from "./choicePathModel"
import { call, desktop, download, type TeamUser } from "./api"
import { languages, useT } from "./i18n"
import {
  choiceDependents,
  makeChoice,
  makeScene,
  palette,
  uid,
  type Character,
  type Choice,
  type Format,
  type Project,
  type Scene,
  type Variable,
} from "./model"
import { bundle } from "./media"
import { canAddScene, sceneLimit, validTitle } from "./outline"
import { RuleEditor } from "./RuleEditor"
import { ChoiceDependencies, ChoiceHistory } from "./ChoiceHistory"
import { historyIndex, validPrior } from "./priorChoices"
import { fold } from "./navigation"
import { validLogic } from "./stateModel"
import { screenplaySource } from "./pageProof"
import ScreenplayReview, { useDraftOptions } from "./ScreenplayExchange"
import { LookupInput, Field, Picker, Popup, SelectionMark } from "./ui"

type Close = { close: () => void }
export function NameDialog({
  title,
  value = "",
  save,
  close,
  canLink = false,
}: {
  title: string
  value?: string
  save: (title: string, link: boolean) => void | Promise<void>
  canLink?: boolean
} & Close) {
  const t = useT()
  const [name, set] = useState(value),
    [link, check] = useState(canLink)
  return (
    <Popup
      title={title}
      close={close}
      submit={() => save(name.trim(), link)}
      disabled={!validTitle(name)}
      button={value ? t("save") : t("create")}
    >
      <Field focus required label={t("title")} value={name} change={set} />
      {canLink && (
        <Checkbox isSelected={link} onChange={check}>
          <Checkbox.Content>
            <Checkbox.Control>
              <Checkbox.Indicator />
            </Checkbox.Control>
            <Label>{t("link")}</Label>
          </Checkbox.Content>
        </Checkbox>
      )}
    </Popup>
  )
}
function ChoiceDestination({
  names,
  selected,
  atLimit,
  choose,
}: {
  names: Map<string, string>
  selected: string
  atLimit: boolean
  choose: (id: string) => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const [limit, show] = useState(40)
  const newLabel = "+ " + t("newScene")
  const items = useMemo(() => {
    const term = fold(query)
    const rows: { id: string; name: string }[] = []
    if (!atLimit && (!term || fold(newLabel).includes(term))) rows.push({ id: "+", name: newLabel })
    for (const [id, name] of names) {
      if (!term || fold(name + " " + id).includes(term)) rows.push({ id, name })
      if (rows.length >= limit) break
    }
    if (!term && names.has(selected) && !rows.some((r) => r.id === selected))
      rows.unshift({ id: selected, name: names.get(selected)! })
    return rows
  }, [names, selected, atLimit, limit, query, newLabel])
  return (
    <div className="choice-destination">
      <ComboBox
        fullWidth
        value={selected || null}
        items={items}
        allowsEmptyCollection
        onChange={(id) => choose(String(id ?? ""))}
        onOpenChange={(open) => {
          if (!open) {
            search("")
            show(40)
          }
        }}
      >
        <Label>{t("target")}</Label>
        <ComboBox.InputGroup>
          <LookupInput
            autoComplete="off"
            onInput={(e) => {
              search(e.currentTarget.value)
              show(40)
            }}
          />
          <ComboBox.Trigger>
            <ChevronDown size={16} />
          </ComboBox.Trigger>
        </ComboBox.InputGroup>
        <ComboBox.Popover
          className="hc-destinations"
          onScrollCapture={(e) => {
            const el = e.target as HTMLElement
            if (el.scrollTop + el.clientHeight >= el.scrollHeight - 60)
              show((n) => Math.min(n + 40, names.size + 1))
          }}
        >
          <ListBox<{ id: string; name: string }> renderEmptyState={() => t("noResults")}>
            {(item) => (
              <ListBox.Item id={item.id} textValue={item.name}>
                {item.name}
                <ListBox.ItemIndicator />
              </ListBox.Item>
            )}
          </ListBox>
        </ComboBox.Popover>
      </ComboBox>
      {selected !== "+" && !atLimit && (
        <Button size="sm" variant="tertiary" onPress={() => choose("+")}>
          {newLabel}
        </Button>
      )}
    </div>
  )
}

const ChoicePaths = lazy(() => import("./ChoicePaths"))
const TestImpact = lazy(() => import("./TestImpact"))

export function ChoiceDialog({
  value,
  scene,
  project,
  save,
  close,
  target,
  createVariable,
  originalProject,
  insert,
  saved,
}: {
  saved: boolean
  insert?: (choice: Choice, variant?: boolean) => void
  originalProject: Project
  target?: string
  createVariable?: (created: (variable: Variable) => void) => void
  value?: Choice
  scene: Scene
  project: Project
  save: (c: Choice | null, created?: Scene) => void
} & Close) {
  const t = useT()
  const i = project.scenes.indexOf(scene)
  const atLimit = project.scenes.length >= sceneLimit
  const canVary = useMemo(
    () => value && value.target !== scene.id && sharedReplies(project).has(value.target),
    [project, value, scene.id],
  )
  const [draft, set] = useState(
    () => value ?? makeChoice(target ?? project.scenes[i + 1]?.id ?? (atLimit ? "" : "+")),
  )
  const [title, name] = useState("")
  const index = useMemo(() => historyIndex(project.scenes, scene.id), [project.scenes, scene.id])
  const linkedBeats = useMemo(
    () => (value ? anchoredNames(project, "choice", new Set([value.id])) : []),
    [project, value],
  )
  const dependents = useMemo(
    () => (value ? choiceDependents(project, new Set([value.id])) : []),
    [project, value],
  )
  const creating = draft.target === "+"
  const validDestination = creating ? !atLimit && validTitle(title) : index.names.has(draft.target)
  const patch = (p: Partial<Choice>) => set((current) => ({ ...current, ...p }))
  const valid = (str: string) => !str.trim() || /^!?[\p{L}\p{N}_.-]+$/u.test(str.trim())
  const variables = project.variables ?? []
  const canSave =
    validDestination &&
    valid(draft.effect) &&
    valid(draft.condition) &&
    validLogic(variables, draft.logic) &&
    validPrior(draft, index)
  const [preview, inspect] = useState<{ project: Project; choice: Choice }>()
  const [check, compare] = useState<CheckDraft>()
  function prepare(action: "save" | "test" | "compare") {
    if (!canSave) return
    const created = creating ? { ...makeScene(title.trim()), section: scene.section } : undefined
    if (created && !canAddScene(project, created)) return
    const choice = {
      ...draft,
      target: created?.id ?? draft.target,
      label: draft.label.trim(),
      effect: draft.effect.trim(),
      condition: draft.condition.trim(),
    }
    if (action === "save") return save(choice, created)
    const next = withChoice(project, scene, value, choice, created)
    if (action === "test") inspect({ project: next, choice })
    else compare({ original: originalProject, draft: next, choiceId: choice.id })
  }
  return (
    <>
      <Popup
        wide
        title={t(value ? "editChoice" : "newChoice")}
        close={close}
        submit={() => prepare("save")}
        leading={
          <div className="choice-checks">
            <Button
              type="button"
              aria-label={t("cxTest")}
              className="choice-test"
              variant="secondary"
              isDisabled={!canSave}
              onPress={() => prepare("test")}
            >
              <Route />
              <span>{t("cxTest")}</span>
            </Button>
            <Button
              type="button"
              aria-label={t("ixTitle")}
              className="choice-test"
              variant="secondary"
              isDisabled={!saved || !canSave}
              onPress={() => prepare("compare")}
            >
              <ListChecks />
              <span>{t("ixTitle")}</span>
            </Button>
          </div>
        }
        disabled={!canSave}
      >
        <Field
          label={t("choiceLabel")}
          value={draft.label}
          change={(label) => patch({ label })}
          focus
          hint={t("continue")}
        />
        <ChoiceDestination
          names={index.names}
          selected={draft.target}
          atLimit={atLimit}
          choose={(target) => patch({ target })}
        />
        {atLimit ? (
          <small>{t("sceneLimitReached")}</small>
        ) : creating ? (
          <Field required label={t("title")} value={title} change={name} />
        ) : null}
        {value && insert && !atLimit && (
          <div className="choice-insert">
            <Button
              size="sm"
              type="button"
              variant="tertiary"
              isDisabled={draft !== value || originalProject !== project}
              onPress={() => insert(value)}
            >
              <BetweenVerticalStart /> {t("ipTitle")}
            </Button>
            {canVary && (
              <Button
                size="sm"
                type="button"
                variant="tertiary"
                isDisabled={draft !== value || originalProject !== project}
                onPress={() => insert(value, true)}
              >
                <GitFork /> {t("rvTitle")}
              </Button>
            )}
            {(draft !== value || originalProject !== project) && <small>{t("ipSaveFirst")}</small>}
          </div>
        )}
        <ChoiceHistory draft={draft} index={index} change={patch} />
        <div className="pair choice-flags">
          <Field
            label={t("condition")}
            value={draft.condition}
            change={(condition) => patch({ condition })}
          />
          <Field label={t("effect")} value={draft.effect} change={(effect) => patch({ effect })} />
        </div>
        <small>{t("logicHint")}</small>
        <RuleEditor
          variables={variables}
          logic={draft.logic}
          hasFlag={!!draft.condition.trim()}
          change={(logic) => patch({ logic })}
          createVariable={createVariable}
        />
        {!!linkedBeats.length && (
          <p>
            {t("baDetach")} {linkedBeats.join(", ")}
          </p>
        )}
        {!!dependents.length && <ChoiceDependencies index={index} rows={dependents} />}
        {value && (
          <div className="choice-insert">
            <Button
              size="sm"
              variant="ghost"
              className="danger"
              isDisabled={!!dependents.length}
              onPress={() => {
                if (!dependents.length) save(null)
              }}
            >
              <Trash2 />
              {t("delete")}
            </Button>
            {!dependents.length && (
              <Button
                size="sm"
                type="button"
                variant="ghost"
                isDisabled={!saved}
                onPress={() =>
                  compare({
                    original: originalProject,
                    draft: withChoice(originalProject, scene, value, null),
                    remove: true,
                    choiceId: value.id,
                  })
                }
              >
                <ListChecks /> {t("ixRemove")}
              </Button>
            )}
          </div>
        )}
      </Popup>
      {check && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <TestImpact check={check} close={() => compare(undefined)} />
        </Suspense>
      )}
      {preview && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <ChoicePaths
            draft={preview}
            original={
              value && (value !== draft || project !== originalProject)
                ? { project: originalProject, choice: value }
                : undefined
            }
            source={scene.id}
            applyRequirements={(changes) => {
              patch(changes)
              inspect(undefined)
            }}
            close={() => inspect(undefined)}
          />
        </Suspense>
      )}
    </>
  )
}
export function CharacterDialog({
  project,
  save,
  close,
  initialName = "",
}: { project: Project; save: (c: Character) => void; initialName?: string } & Close) {
  const t = useT()
  const [name, setName] = useState(initialName),
    [description, setDescription] = useState("")
  const [color, setColor] = useState(palette[project.characters.length % palette.length])
  return (
    <Popup
      title={t("newCharacter")}
      close={close}
      submit={() => save({ id: uid(), name: name.trim(), color, description })}
      disabled={!validTitle(name)}
    >
      <Field label={t("name")} focus required value={name} change={setName} />
      <Field
        label={t("description")}
        multi
        hint={t("characterHint")}
        value={description}
        change={setDescription}
      />
      <ColorSwatchPicker value={color} aria-label={t("color")} onChange={(v) => setColor(v.toString("hex"))}>
        {palette.map((c) => (
          <ColorSwatchPicker.Item color={c} key={c}>
            <ColorSwatchPicker.Swatch />
            <ColorSwatchPicker.Indicator />
          </ColorSwatchPicker.Item>
        ))}
      </ColorSwatchPicker>
    </Popup>
  )
}

export function ExportDialog({
  project,
  close,
  preview,
  delivery,
}: { project: Project; preview: () => void; delivery: () => void } & Close) {
  const t = useT()
  const [includeTitle, title] = useState(true),
    [contact, reveal] = useState(false)
  const [format, setFormat] = useState<Format | "plotema" | "pdf">(
    project.assets?.length ? "plotema" : "json",
  )
  const [review, inspect] = useState(false)
  const { options, controls } = useDraftOptions(project, format)
  const convert = () =>
    call<string>("export", {
      project: screenplaySource(project, includeTitle, contact),
      format,
      screenplay: options,
    })
  if (review && (format === "fdx" || format === "fountain"))
    return (
      <ScreenplayReview
        read={async () => ({ format, title: project.title, text: await convert() })}
        confirm={async ({ text }) => {
          if (await download(project.title, format, text)) close()
        }}
        close={close}
        back={() => inspect(false)}
        button={t("export")}
      />
    )
  return (
    <Popup
      title={t("export")}
      close={close}
      submit={async () => {
        if (format === "pdf") return preview()
        const data =
          format === "plotema"
            ? await bundle(project)
            : format === "json"
              ? JSON.stringify(project)
              : await convert()
        if (await download(project.title, format, data)) close()
      }}
      button={t(format === "pdf" ? "spPages" : "export")}
    >
      <Picker
        label={t("format")}
        value={format}
        change={(v) => setFormat(v as typeof format)}
        options={{
          plotema: "Plotema (.plotema)",
          json: "JSON (.json)",
          pdf: "PDF (.pdf)",
          fountain: "Fountain (.fountain)",
          fdx: "Final Draft (.fdx)",
          csv: "CSV (.csv)",
        }}
      />
      <p>{t(format === "plotema" ? "projectBundle" : format === "pdf" ? "spPdfHint" : format)}</p>
      {(format === "fdx" || format === "fountain") && project.titlePage && (
        <>
          <SelectionMark
            caption
            checked={includeTitle}
            label={t("spIncludeMeta")}
            set={(v) => {
              title(v)
              reveal(false)
            }}
          />
          {includeTitle && project.titlePage.contact && (
            <SelectionMark caption checked={contact} label={t("spIncludeContact")} set={reveal} />
          )}
        </>
      )}
      {controls}
      {options && (
        <Button type="button" variant="secondary" onPress={() => inspect(true)}>
          {t("oxReview")}
        </Button>
      )}
      {format === "plotema" ? (
        <small>{t("bundleLimit")}</small>
      ) : format === "json" && project.assets?.length ? (
        <small>{t("jsonRefs")}</small>
      ) : (
        <small>{t("linearHint")}</small>
      )}
      <Button variant="secondary" onPress={delivery}>
        {t("delivery")} · {t("runtimeExport")}
      </Button>
      {format !== "pdf" && (
        <Button variant="secondary" onPress={preview}>
          {t("spPages")}
        </Button>
      )}
    </Popup>
  )
}

export const preferences = {
  theme: "dark",
  language: "en",
  size: "medium",
  font: "mono",
  writing: "all",
  writingKeys: keyProfiles.plotema as WritingKeys,
  keyHints: false,
  scriptView: "scene" as "scene" | "group" | "all",
  typewriter: "off" as "off" | "upper" | "middle",
  resume: false,
}
export type Preferences = typeof preferences
export function ScriptSettings({
  prefs,
  set,
  detail = false,
}: {
  prefs: Preferences
  set: (v: Preferences) => void
  detail?: boolean
}) {
  const t = useT()
  return (
    <>
      <div className={detail ? "writing-options" : "pair writing-options"}>
        <Picker
          label={t("swLayout")}
          value={prefs.scriptView}
          change={(scriptView) => set({ ...prefs, scriptView: scriptView as Preferences["scriptView"] })}
          options={{ scene: t("swSingle"), group: t("swGroup"), all: t("swAll") }}
        />
        {detail && <small>{prefs.scriptView === "group" ? t("swLayoutGroup") : t("swLayoutHint")}</small>}
        <Picker
          label={t("swType")}
          value={prefs.typewriter}
          change={(typewriter) => set({ ...prefs, typewriter: typewriter as Preferences["typewriter"] })}
          options={{ off: t("offValue"), upper: t("swUpper"), middle: t("swMiddle") }}
        />
        {detail && <small>{t("swTypeHint")}</small>}
      </div>
      <WritingKeyButton writingKeys={prefs.writingKeys} keyHints={prefs.keyHints} save={(values) => set({ ...prefs, ...values })} />
      <div className="writing-resume">
        <SelectionMark
          caption
          checked={prefs.resume}
          set={(resume) => set({ ...prefs, resume })}
          label={t("swResume")}
        />
        <small>{t("swResumeHint")}</small>
      </div>
    </>
  )
}
export function Settings({
  prefs,
  set,
  signOut,
  sourceAvailable,
  user,
  close,
}: {
  prefs: Preferences
  set: (v: Preferences) => void
  signOut: () => Promise<void>
  sourceAvailable: boolean
  user?: TeamUser
} & Close) {
  const t = useT()
  return (
    <Popup title={t("settings")} close={close}>
      {user && (
        <div className="account-summary">
          {t("teamAccount")} <strong>{user.displayName}</strong> (@{user.username}) ·{" "}
          {t(user.role === "admin" ? "teamAdmin" : user.role === "editor" ? "teamEditor" : "teamRole")}
        </div>
      )}
      <div className="pair writing-options">
        <Picker
          label={t("language")}
          value={prefs.language}
          change={(language) => set({ ...prefs, language })}
          options={languages}
        />
        <Picker
          label={t("theme")}
          value={prefs.theme}
          change={(theme) => set({ ...prefs, theme })}
          options={{ dark: t("dark"), light: t("light") }}
        />
      </div>
      <div className="pair writing-options">
        <Picker
          label={t("font")}
          value={prefs.font}
          change={(font) => set({ ...prefs, font })}
          options={{ mono: t("mono"), sans: t("sans") }}
        />
        <Picker
          label={t("size")}
          value={prefs.size}
          change={(size) => set({ ...prefs, size })}
          options={{ small: t("small"), medium: t("medium"), large: t("large") }}
        />
      </div>
      <Picker
        label={t("wcSuggest")}
        value={prefs.writing}
        change={(writing) => set({ ...prefs, writing })}
        options={{ all: t("wcAll"), headings: t("wcCues"), manual: t("wcManual") }}
      />
      <small>{t("wcTip").replace("{shortcut}", keys.wcPrompt)}</small>
      <ScriptSettings {...{ prefs, set }} />
      <div className="row spread">
        <small>Plotema 0.1.0 RC1 · AGPL-3.0</small>
        {!desktop && (
          <Link
            href={sourceAvailable ? "/source" : "https://github.com/tomasmarekk/plotema"}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t("source")}
          </Link>
        )}
      </div>
      {!desktop && (
        <Button variant="secondary" onPress={() => void signOut()}>
          {t("logout")}
        </Button>
      )}
    </Popup>
  )
}
