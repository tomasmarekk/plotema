import { useMemo, useState } from "react"
import { Button, ComboBox, ListBox } from "@heroui/react"
import {
  Archive,
  Brain,
  Tags,
  BookOpen,
  CalendarRange,
  Check,
  ChevronDown,
  Clapperboard,
  FileText,
  FolderTree,
  GitBranch,
  Globe2,
  Images,
  Languages,
  Layers3,
  MapPin,
  Network,
  SlidersHorizontal,
  Target,
  Users,
  Variable,
  X,
} from "lucide-react"
import { useT } from "./i18n"
import { LookupInput, Icon, Menu } from "./ui"
import { runtimeLocales } from "./runtimeText"
import {
  areaKeys,
  areas,
  paragraphTypes,
  searchScopes,
  type Area,
  type Results,
  type Filters,
} from "./findModel"
import type { Project, Scene } from "./model"
import { FindPerson, TargetLanguage } from "./ScriptLineFilters"
import type { SpeakerSource } from "./useSpeakerSearch"

const scriptAreas = ["script", "scenes", "choices", "production", "translations"] as const

const icons = {
  script: FileText,
  scenes: Clapperboard,
  choices: GitBranch,
  production: SlidersHorizontal,
  translations: Languages,
  characters: Users,
  locations: MapPin,
  assets: Images,
  storylines: Layers3,
  knowledge: Brain,
  breakdown: Tags,
  relationships: Network,
  objectives: Target,
  chronology: CalendarRange,
  structure: FolderTree,
  world: Globe2,
  variables: Variable,
}

export function AreaIcon({ area }: { area: Area | "" }) {
  const Symbol = area ? icons[area] : BookOpen
  return <Symbol size={15} />
}

type Option = { id: string; name: string }
function NarrowList({
  label,
  value,
  rows,
  choose,
}: {
  label: string
  value: string
  rows: Option[]
  choose: (id: string) => void
}) {
  const [query, search] = useState("")
  const [size, more] = useState(40)
  const t = useT()
  const items = useMemo(() => {
    const term = query.trim().toLocaleLowerCase()
    const found = rows
      .filter((v) => [v.name, v.id].some((x) => x.toLocaleLowerCase().includes(term)))
      .slice(0, size)
    const current = rows.find((v) => v.id === value)
    if (current && !term && !found.includes(current)) found.unshift(current)
    return found
  }, [rows, query, size, value])
  return (
    <div className="fs-combo">
      <ComboBox
        aria-label={label}
        fullWidth
        items={items}
        allowsEmptyCollection
        value={value || null}
        onChange={(v) => {
          if (v !== null) choose(String(v))
        }}
        onOpenChange={(open) => {
          if (!open) {
            search("")
            more(40)
          }
        }}
      >
        <ComboBox.InputGroup>
          <LookupInput
            placeholder={label}
            autoComplete="off"
            onInput={(e) => {
              search(e.currentTarget.value)
              more(40)
            }}
          />
          <ComboBox.Trigger>
            <ChevronDown size={14} />
          </ComboBox.Trigger>
        </ComboBox.InputGroup>
        <ComboBox.Popover
          className="fs-items"
          onScrollCapture={(event) => {
            const el = event.target as HTMLElement
            if (el.scrollTop + el.clientHeight > el.scrollHeight - 60)
              more((n) => Math.min(rows.length, n + 40))
          }}
        >
          <ListBox<Option> renderEmptyState={() => t("noResults")}>
            {(o) => (
              <ListBox.Item id={o.id} textValue={o.name}>
                <span className="ellipsis" title={o.id}>
                  {o.name}
                </span>
                <ListBox.ItemIndicator />
              </ListBox.Item>
            )}
          </ListBox>
        </ComboBox.Popover>
      </ComboBox>
      {value && (
        <Icon label={t("clear") + " · " + label} run={() => choose("")}>
          <X />
        </Icon>
      )}
    </div>
  )
}

export function FindFilters({
  project,
  script,
  scene,
  scopes,
  value,
  set,
  results,
  mode,
  reset,
}: {
  project?: Project
  script?: SpeakerSource
  scene?: Scene
  scopes: ReturnType<typeof searchScopes>
  value: Filters
  set: (changes: Partial<Filters>) => void
  results?: Results
  mode: boolean
  reset: () => void
}) {
  const t = useT()
  const [picking, pick] = useState(false)
  const speakers = useMemo(
    () => project?.characters.map((c) => ({ id: c.id, name: c.name })) ?? [],
    [project?.characters],
  )
  const tags = useMemo(
    () => runtimeLocales(project ?? { scenes: scene ? [scene] : [] }).map((id) => ({ id, name: id })),
    [project, scene],
  )
  const range = [
    { id: "all", label: t(script ? "script" : "findAll"), icon: <Archive /> },
    ...(scene ? [{ id: "here", label: t("findHere") + " · " + scene.title, icon: <FileText /> }] : []),
    ...scopes.map((g) => ({
      id: "group/" + g.id,
      label: g.name + " · " + g.sceneIds.length,
      icon: <FolderTree />,
    })),
  ]
  const selectedRange = range.find((g) => g.id === (value.scope || "all"))?.label
  const counts = results?.areas
  const filtered = !!(
    value.scope ||
    value.locale ||
    value.speakerId ||
    value.kinds.length ||
    value.area !== (mode ? "script" : "")
  )
  return (
    <aside className="fs-filters" aria-label={t("findFilters")}>
      <div className="row spread">
        <h3>{t("findScope")}</h3>
        <Button size="sm" variant="ghost" isDisabled={!filtered} onPress={reset}>
          {t("findReset")}
        </Button>
      </div>
      <Menu
        label={t("findScope")}
        valueLabel={selectedRange}
        items={range}
        style="fs-range"
        select={(id) => set({ scope: id === "all" ? "" : id })}
      >
        <span className="ellipsis">{selectedRange}</span>
        <ChevronDown />
      </Menu>
      {script && <small>{t("gpOmitted")}</small>}
      <div className="fs-types">
        <Menu
          style="fs-range"
          label={t("findType")}
          select={(id) =>
            set({
              kinds:
                id === "all"
                  ? []
                  : paragraphTypes.filter((k) =>
                      k === id ? !value.kinds.includes(k) : value.kinds.includes(k),
                    ),
            })
          }
          items={[
            { id: "all", label: t("all"), icon: !value.kinds.length ? <Check /> : undefined },
            ...paragraphTypes.map((id) => ({
              id,
              label: t(id),
              icon: value.kinds.includes(id) ? <Check /> : undefined,
            })),
          ]}
        >
          <span className="ellipsis">
            {value.kinds.length ? value.kinds.map((id) => t(id)).join(", ") : t("findType")}
          </span>
          <ChevronDown />
        </Menu>
        {speakers.length > 0 && (
          <NarrowList
            key={"speaker" + value.speakerId}
            label={t("findPeople")}
            value={value.speakerId}
            rows={speakers}
            choose={(speakerId) => set({ speakerId })}
          />
        )}
        {script && (
          <>
            <div className="fs-combo">
              <Button
                size="sm"
                variant="tertiary"
                className="fs-range"
                aria-label={t("findPeople")}
                onPress={() => pick(true)}
              >
                <span className="ellipsis">{value.speakerName || t("findPeople")}</span>
                <ChevronDown />
              </Button>
              {value.speakerId && (
                <Icon
                  label={t("clear") + " · " + t("findPeople")}
                  run={() => set({ speakerId: "", speakerName: "" })}
                >
                  <X />
                </Icon>
              )}
            </div>
            {picking && (
              <FindPerson
                source={script}
                title={t("findPeople")}
                close={() => pick(false)}
                select={(person) => {
                  set({ speakerId: person.id, speakerName: person.name })
                  pick(false)
                }}
              />
            )}
            <TargetLanguage
              value={value.locale}
              tags={tags.map((x) => x.id)}
              change={(locale) => set({ locale, area: locale ? "translations" : value.area })}
            />
          </>
        )}
        {!script && tags.length > 0 && (
          <NarrowList
            key={"language" + value.locale}
            label={t("rsLanguage")}
            value={value.locale}
            rows={tags}
            choose={(locale) => set({ locale, area: locale ? "translations" : value.area })}
          />
        )}
      </div>
      <h3>{t("findAreas")}</h3>
      <div className="fs-areas">
        {(["", ...(script ? scriptAreas : areas)] as const).map((area) => {
          const count =
            counts &&
            (area ? (counts[area] ?? 0) : Object.values(counts).reduce<number>((n, x) => n + (x ?? 0), 0))
          const label = t(area ? areaKeys[area] : "all")
          return (
            <Button
              key={area}
              variant="ghost"
              size="sm"
              aria-pressed={value.area === area}
              aria-label={label}
              onPress={() => set({ area, locale: area && area !== "translations" ? "" : value.locale })}
            >
              <AreaIcon area={area} />
              <span className="ellipsis" title={label}>
                {label}
              </span>
              <small>
                {count === undefined
                  ? ""
                  : count.toLocaleString() + (results?.truncated && count > 0 ? "+" : "")}
              </small>
            </Button>
          )
        })}
      </div>
    </aside>
  )
}
