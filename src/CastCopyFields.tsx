import { useMemo, useState, type ReactNode } from "react"
import { Button, Checkbox, Input, Label, TextField } from "@heroui/react"
import { ArrowLeft, ArrowRight, ArrowRightLeft, ChevronDown, CircleAlert, UserPlus } from "lucide-react"
import { useT } from "./i18n"
import { AssetMedia } from "./Assets"
import { Portrait } from "./CastPortrait"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { castIndex, matchesCast, mergeCandidates } from "./castMergeModel"
import type { Asset, Character } from "./model"
import {
  assetKey,
  blankFields,
  copyLabels,
  detail,
  details,
  extraFields,
  newChoice,
  sameMedia,
  selected,
  type Catalog,
  type CopyChoice,
  type Choices,
} from "./castCopyModel"

export function CheckBox({
  label,
  checked,
  mixed,
  change,
  disabled,
  children,
}: {
  label: string
  checked: boolean
  mixed?: boolean
  change: (v: boolean) => void
  disabled?: boolean
  children?: ReactNode
}) {
  return (
    <Checkbox
      className="cc-check"
      aria-label={label}
      isSelected={checked}
      isIndeterminate={mixed}
      isDisabled={disabled}
      onChange={change}
    >
      <Checkbox.Content>
        <Checkbox.Control>
          <Checkbox.Indicator />
        </Checkbox.Control>
        {children != null && <Label>{children}</Label>}
      </Checkbox.Content>
    </Checkbox>
  )
}

export function Person({
  person,
  book,
  compact = false,
}: {
  person: Character
  book: Catalog
  compact?: boolean
}) {
  const hint = person.profile?.role || person.profile?.occupation || person.profile?.aliases
  return (
    <span className="cc-person">
      <Portrait character={person} assets={book.media} />
      <span>
        <strong dir="auto">{person.name}</strong>
        {hint && <small dir="auto">{hint}</small>}
        {!compact && <code dir="ltr">{person.id}</code>}
      </span>
    </span>
  )
}

function Match({
  source,
  local,
  choices,
  choose,
  close,
}: {
  source: Character
  local: Catalog
  choices: Choices
  choose: (other: Character) => void
  close: () => void
}) {
  const t = useT()
  const [query, search] = useState("")
  // Use a private key to compare names even when both projects use the same IDs.
  const candidates = useMemo(
    () => mergeCandidates(castIndex([{ ...source, id: "" }, ...local.people.values()]), ""),
    [source, local],
  )
  const used = new Set([...choices.values()].filter((c) => c.sourceId !== source.id).map((c) => c.targetId))
  const results = candidates.filter((r) => matchesCast(r.search, query))
  return (
    <div className="cc-match">
      <div className="cc-toolbar">
        <Button size="sm" variant="ghost" onPress={close}>
          <ArrowLeft />
          {t("back")}
        </Button>
        <h3>{t("ccExisting")}</h3>
      </div>
      <WorldSearch label={t("cmSearch")} value={query} update={search} />
      {!results.length && <p>{t("noResults")}</p>}
      <Windowed key={query} items={results} size={16} label={t("characters")}>
        {({ person, reason }) => (
          <Button
            key={person.id}
            variant="ghost"
            className="cc-match-item"
            aria-label={person.name + " · " + person.id}
            isDisabled={used.has(person.id)}
            onPress={() => choose(person)}
          >
            <Person person={person} book={local} />
            {used.has(person.id) ? <small>{t("ccUnavailable")}</small> : reason && <small>{t(reason)}</small>}
            <ArrowRight />
          </Button>
        )}
      </Windowed>
    </div>
  )
}

export function FileInfo({ asset }: { asset: Asset }) {
  const [open, expand] = useState(false)
  return (
    <div className="cc-file">
      <Button size="sm" variant="ghost" aria-expanded={open} onPress={() => expand(!open)}>
        <span dir="auto">{asset.name}</span>
        <ChevronDown />
      </Button>
      <small>
        {asset.mime} · {(asset.bytes / 1024).toFixed(1)} KiB
      </small>
      {asset.description && <span dir="auto">{asset.description}</span>}
      {open && (
        <>
          <AssetMedia asset={asset} />
          <code dir="ltr">{asset.hash}</code>
        </>
      )}
    </div>
  )
}

type ProfileData = { source: Catalog; local: Catalog; item: CopyChoice }
export function Fields({ source, local, item, update }: ProfileData & { update?: (c: CopyChoice) => void }) {
  const t = useT()
  const person = source.people.get(item.sourceId)!,
    target = local.people.get(item.targetId)
  const custom = extraFields(person, target).filter((f) => update || item.custom.includes(f.index))
  const assets = (person.profile?.assetIds ?? []).filter((id) => update || item.assetIds.includes(id))
  const existing = new Set(target?.profile?.assetIds?.map((id) => assetKey(local.media.get(id)!)))
  const fields = details(person, target).filter((k) => update || item.fields.includes(k))
  const media = assets.length > 0 || fields.includes("portrait")
  function row(
    id: string,
    label: string,
    from: ReactNode,
    to: ReactNode,
    checked: boolean,
    change: (v: boolean) => void,
    reason?: string,
  ) {
    return (
      <div key={id} className="cc-property" data-picked={checked}>
        <div>
          {update ? (
            <CheckBox label={label} checked={checked} disabled={!!reason} change={change}>
              {label}
            </CheckBox>
          ) : (
            <strong dir="auto">{label}</strong>
          )}
          {reason && <small>{reason}</small>}
        </div>
        {target && (
          <div className="cc-old">
            <small>{t(update ? "ccLocal" : "findBefore")}</small>
            <div dir="auto">{to || "—"}</div>
          </div>
        )}
        <div>
          <small>{t(update ? "ccSource" : "findAfter")}</small>
          <div dir="auto">{from}</div>
        </div>
      </div>
    )
  }
  return (
    <div className="cc-fields" data-local={!!target} data-edit={!!update}>
      {update && (
        <div className="cc-toolbar">
          <h3>{t("ccFields")}</h3>
          <span className="spacer" />
          <Button
            size="sm"
            variant="ghost"
            onPress={() =>
              update({ ...item, fields: [...new Set([...item.fields, ...blankFields(person, target)])] })
            }
          >
            {t("ccBlank")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => update({ ...item, fields: [], custom: [], assetIds: [] })}
          >
            {t("ccClear")}
          </Button>
        </div>
      )}
      {update && <p>{t("ccPick")}</p>}
      {media && update && <p className="cc-note">{t("ccMedia")}</p>}
      {!!fields.length && (
        <div className="cc-columns">
          <span>{t("wtFields")}</span>
          {target && <span>{t(update ? "ccLocal" : "findBefore")}</span>}
          <span>{t(update ? "ccSource" : "findAfter")}</span>
        </div>
      )}
      {fields.map((k) => {
        const from = detail(person, k),
          to = detail(target, k)
        const same = k === "portrait" ? sameMedia(source.media.get(from), local.media.get(to)) : from === to
        function display(value: string, book: Catalog) {
          if (!value) return ""
          if (k === "portrait") return <FileInfo asset={book.media.get(value)!} />
          if (k === "color")
            return (
              <span className="cc-color">
                <span style={{ backgroundColor: value }} />
                {value}
              </span>
            )
          return value
        }
        return row(
          k,
          t(copyLabels[k]),
          display(from, source),
          display(to, local),
          item.fields.includes(k),
          (v) => update?.({ ...item, fields: selected(item.fields, k, v) }),
          same ? t("ccSame") : undefined,
        )
      })}
      {!!custom.length && <h3>{t("castFields")}</h3>}
      <Windowed items={custom} label={t("castFields")} size={20}>
        {(f) =>
          row(
            "c" + f.index,
            f.name,
            f.value,
            f.old,
            item.custom.includes(f.index),
            (v) => update?.({ ...item, custom: selected(item.custom, f.index, v) }),
            f.ambiguous ? t("ccAmbiguous") : f.old === f.value ? t("ccSame") : undefined,
          )
        }
      </Windowed>
      {!!assets.length && <h3>{t("castMedia")}</h3>}
      <Windowed items={assets} label={t("castMedia")} size={12}>
        {(id) => {
          const file = source.media.get(id)!
          const same = existing.has(assetKey(file))
          return row(
            "a" + id,
            file.name,
            <FileInfo asset={file} />,
            same ? t("ccSame") : "",
            item.assetIds.includes(id),
            (v) => update?.({ ...item, assetIds: selected(item.assetIds, id, v) }),
            same ? t("ccSame") : undefined,
          )
        }}
      </Windowed>
    </div>
  )
}

export function Configure({
  source,
  local,
  item,
  choices,
  duplicate,
  invalid,
  save,
}: ProfileData & {
  choices: Choices
  duplicate: boolean
  invalid: boolean
  save: (c: CopyChoice) => void
}) {
  const t = useT()
  const [matching, match] = useState(false)
  const person = source.people.get(item.sourceId)!,
    target = local.people.get(item.targetId)
  function assign(other?: Character) {
    if ((other?.id ?? "") !== item.targetId) save(newChoice(person, other))
    match(false)
  }
  return (
    <>
      <div className="cc-identity">
        <Person person={person} book={source} />
        <ArrowRight />
        {target ? (
          <Person person={target} book={local} />
        ) : (
          <TextField
            className="cc-name"
            value={item.name}
            onChange={(name) => save({ ...item, name, allowDuplicateName: false })}
            isInvalid={invalid}
          >
            <Label>{t("ccName")}</Label>
            <Input dir="auto" maxLength={1024} />
          </TextField>
        )}
      </div>
      {duplicate && (
        <div className="cc-collision">
          <p>
            <CircleAlert />
            {t("ccDuplicate")}
          </p>
          <CheckBox
            label={t("ccAllow")}
            checked={item.allowDuplicateName}
            change={(v) => save({ ...item, allowDuplicateName: v })}
          >
            {t("ccAllow")}
          </CheckBox>
        </div>
      )}
      {matching ? (
        <Match source={person} local={local} choices={choices} choose={assign} close={() => match(false)} />
      ) : (
        <>
          <div className="cc-toolbar cc-target">
            <span className="spacer" />
            {target && (
              <Button size="sm" variant="ghost" onPress={() => assign()}>
                <UserPlus />
                {t("ccNew")}
              </Button>
            )}
            {local.people.size > 0 && (
              <Button size="sm" variant="secondary" onPress={() => match(true)}>
                <ArrowRightLeft />
                {t("ccExisting")}
              </Button>
            )}
          </div>
          <Fields key={item.targetId} source={source} local={local} item={item} update={save} />
        </>
      )}
    </>
  )
}
