import { useMemo, useState } from "react"
import type { Credits } from "./castModel"
import { useGridLabels, useT } from "./i18n"
import { TableViews } from "./TableViews"
import { TableConditions, TableSort } from "./TableOptions"
import { Popup } from "./ui"
import {
  castCounts,
  measures,
  type CastData,
  type Counts,
  freshCast,
  matching,
  operatorsFor,
  properties,
  validCastRule,
  type CastSettings,
  type CastView,
} from "./castSheetModel"

type Props = {
  panel: "views" | "save" | "filters" | "sort"
  project: CastData
  counts?: Counts
  credits?: Map<string, Credits>
  state: CastView
  valid: boolean
  apply: (v: CastView) => void
  close: () => void
}

function production(key: "lines" | "pickup"): CastSettings {
  return {
    ...freshCast(),
    missing: key === "lines" ? "actor" : "",
    groups: [{ rules: [{ column: `count:${key}`, op: "gt", value: "0" }] }],
    sorts: [
      { column: `count:${key}`, direction: "descending" },
      { column: "name", direction: "ascending" },
    ],
  }
}
function Summary({ settings: s }: { settings: CastSettings }) {
  const t = useT(),
    l = useGridLabels()
  const n =
    s.groups.reduce((n, g) => n + g.rules.length, 0) + [s.query, s.story, s.missing].filter(Boolean).length
  return (
    <span className="dv-summary">
      {l("columns")} {s.columns.length}
      {n ? " · " + t("filter") + " " + n : ""}
      {s.sorts.length ? " · " + t("dvSort") + " " + s.sorts.length : ""}
    </span>
  )
}
export function CastViews({ panel, project, counts, credits, state, valid, apply, close }: Props) {
  const t = useT()
  const { settings } = state
  const options = properties(settings.columns, t)
  const [groups, set] = useState(settings.groups)
  const ready = groups.every((g) => g.rules.every(validCastRule))
  const needsWords =
    panel === "filters" && measures({ ...settings, groups, sorts: [] }).includes("count:words")
  const totals = useMemo(
    () => (credits && needsWords ? castCounts(credits, settings.story, true) : counts),
    [counts, credits, settings.story, needsWords],
  )
  const preview =
    ready && totals && valid
      ? matching(project.characters, totals, { ...settings, groups, sorts: [] }).length
      : undefined
  function change(patch: Partial<CastSettings>) {
    apply({ ...state, settings: { ...settings, ...patch } })
  }
  if (panel === "sort")
    return (
      <TableSort
        options={options}
        initial={settings.sorts}
        close={close}
        apply={(sorts) => change({ sorts })}
        reset={t("clear")}
      />
    )
  if (panel === "filters")
    return (
      <Popup wide close={close} title={t("dvAdvanced")} disabled={!ready} submit={() => change({ groups })}>
        <div className="dv-editor">
          <p>{t("cvRules")}</p>
          <TableConditions
            groups={groups}
            set={set}
            options={options}
            initial="name"
            predicates={operatorsFor}
            valid={validCastRule}
          />
          {!ready ? (
            <small className="danger">{t("dvInvalid")}</small>
          ) : (
            preview !== undefined && (
              <strong role="status">
                {t("cvPreview")} · {preview} / {project.characters.length}
              </strong>
            )
          )}
        </div>
      </Popup>
    )
  return (
    <TableViews
      id={project.id}
      state={state}
      valid={valid}
      library="castView"
      saveAs={panel === "save"}
      apply={apply}
      close={close}
      presets={[
        { label: "castVoice", settings: freshCast() },
        { label: "castProfile", settings: freshCast("castProfile") },
        { label: "castBiography", settings: freshCast("castBiography") },
        { label: "cvUncast", settings: production("lines") },
        { label: "cvPickups", settings: production("pickup") },
      ]}
      summary={(settings) => <Summary settings={settings} />}
      sharingHint={t("cvShare")}
    />
  )
}
