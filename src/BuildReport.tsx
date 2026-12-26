import { useState } from "react"
import { Button, Meter, Table } from "@heroui/react"
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  ChevronDown,
  Copy,
  FileCheck2,
  Languages,
  LockKeyhole,
  TriangleAlert,
} from "lucide-react"
import { useT, type Key } from "./i18n"
import { Icon, Menu } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import { sceneLabel } from "./model"
import {
  blocking,
  issueContext,
  issueLabels,
  type BuildIssue,
  type BuildOptions,
  type BuildReport as Report,
  type DeliveryIndex,
} from "./deliveryModel"

const voiceIssues = [
  ["pickup", "rtVoicePickup"],
  ["pending", "rtVoicePending"],
  ["missing", "rtVoiceMissing"],
] as const

const voiceHint = {
  recorded: "rtVoiceSkip",
  complete: "rtVoiceRequired",
  linked: "rtVoiceLegacy",
} as const

export function CopyText({ text, label }: { text: string; label: string }) {
  const [copied, set] = useState(false)
  if (!navigator.clipboard) return null
  return (
    <Icon
      label={label}
      disabled={!text}
      run={() => {
        void navigator.clipboard
          .writeText(text)
          .then(() => {
            set(true)
            setTimeout(() => set(false), 1600)
          })
          .catch(() => set(false))
      }}
    >
      {copied ? <Check /> : <Copy />}
    </Icon>
  )
}

export function BuildReport({
  index,
  report,
  options,
  edit,
  localize,
}: {
  index: DeliveryIndex
  report: Report
  options: BuildOptions
  edit: (issue: BuildIssue) => void
  localize: (locale: string, id?: string, sceneId?: string) => void
}) {
  const t = useT(),
    [q, search] = useState(""),
    [filter, pick] = useState<Key>("rtAllIssues")
  const metrics: [Key, number][] = [
    ["scenes", report.scenes],
    ["dialogue", report.dialogue],
    ["choices", report.choices],
    ["characters", report.characters],
    ["rtSound", report.audio],
    ["rtExcluded", report.excluded],
  ]
  if (report.objectives) metrics.push(["objectives", report.objectives], ["objStages", report.stages ?? 0])
  const query = q.trim().toLocaleLowerCase()
  const items = report.issues.filter((item) => {
    const k = blocking(item, options) ? "rtCheck" : "rtNote"
    if (filter !== "rtAllIssues" && k !== filter) return false
    if (!query) return true
    const { text, speaker } = issueContext(index, item)
    return [
      text,
      speaker,
      item.lineId,
      item.objectiveId,
      item.stageId,
      index.objectives.get(item.objectiveId ?? "")?.title,
      item.locale,
      index.scenes.get(item.sceneId)?.scene.title,
      t(issueLabels[item.code]),
    ].some((s) => s?.toLocaleLowerCase().includes(query))
  })
  const total = report.issues.length
  const voice = report.voice
  const voiceTitle = t(report.coverage.length ? "rtSourceVoice" : "rtVoiceReady")
  const dubs = report.coverage.filter((row) => row.dubbed !== undefined)
  return (
    <>
      <section className="dl-report-head">
        <div className="dl-row">
          {report.blocked ? <AlertCircle className="dl-danger" /> : <FileCheck2 className="dl-good" />}
          <h2>{t(report.blocked ? "rtBlocked" : "rtReady")}</h2>
          <span className="spacer" />
          {!!report.bytes && <small>{report.bytes.toLocaleString()} B</small>}
        </div>
        <dl>
          {metrics.map(([k, n]) => (
            <div key={k}>
              <dt>{t(k)}</dt>
              <dd>{n.toLocaleString()}</dd>
            </div>
          ))}
        </dl>
        {!!report.sha256 && (
          <div className="dl-row dl-hash">
            <small>SHA-256</small>
            <code className="ellipsis" title={report.sha256}>
              {report.sha256}
            </code>
            <CopyText label={t("rtCopyHash")} text={report.sha256} />
          </div>
        )}
      </section>
      {voice && voice.total > 0 && (
        <section className="dl-voice">
          <div className="dl-row">
            <h3>{voiceTitle}</h3>
            <span className="spacer" />
            <strong>
              {voice.ready.toLocaleString()} / {voice.total.toLocaleString()}
            </strong>
          </div>
          <Meter aria-label={voiceTitle} value={voice.ready} maxValue={voice.total} size="sm">
            <Meter.Track>
              <Meter.Fill />
            </Meter.Track>
          </Meter>
          {voice.ready < voice.total && (
            <>
              <dl>
                {voiceIssues.map(([key, label]) => (
                  <div key={key}>
                    <dt>{t(label)}</dt>
                    <dd>{voice[key].toLocaleString()}</dd>
                  </div>
                ))}
              </dl>
              <p className={options.audioPolicy === "recorded" ? undefined : "dl-warn"}>
                {t(voiceHint[options.audioPolicy ?? "linked"])}
              </p>
            </>
          )}
          {!!dubs.length && (
            <div className="dl-dubs">
              <h3>{t("rtDubs")}</h3>
              <dl>
                {dubs.map((row) => (
                  <div key={row.locale}>
                    <dt>{row.locale}</dt>
                    <dd>
                      {row.dubbed?.toLocaleString()} / {voice.total.toLocaleString()}
                    </dd>
                  </div>
                ))}
              </dl>
              <p>{t("rtDubNote")}</p>
            </div>
          )}
        </section>
      )}
      {!!report.coverage.length && (
        <section>
          <h3>{t("rtRange")}</h3>
          <Table className="dl-coverage" variant="secondary">
            <Table.ScrollContainer>
              <Table.Content aria-label={t("rtRange")}>
                <Table.Header>
                  <Table.Column isRowHeader>{t("language")}</Table.Column>
                  <Table.Column>{t("rtTranslated")}</Table.Column>
                  <Table.Column>{t("rtApproved")}</Table.Column>
                  <Table.Column>{t("rtSubstituted")}</Table.Column>
                </Table.Header>
                <Table.Body>
                  {report.coverage.map((c) => (
                    <Table.Row key={c.locale} id={c.locale} textValue={c.locale}>
                      <Table.Cell>
                        <Button size="sm" variant="ghost" onPress={() => localize(c.locale)}>
                          <Languages />
                          {c.locale}
                          <ArrowUpRight />
                        </Button>
                      </Table.Cell>
                      <Table.Cell>
                        {c.translated} / {c.total}
                      </Table.Cell>
                      <Table.Cell>
                        <div className="dl-row">
                          {c.final} / {c.total}
                          <span className="dl-meter">
                            <i style={{ width: (c.total ? (100 * c.final) / c.total : 100) + "%" }} />
                          </span>
                        </div>
                      </Table.Cell>
                      <Table.Cell>
                        <span className={c.fallback ? "dl-warn" : ""}>{c.fallback}</span>
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
          </Table>
        </section>
      )}
      <section className="dl-diagnostics">
        <div className="dl-row">
          <h3>
            {t("issues")} · {total}
            {report.truncated ? "+" : ""}
          </h3>
          <span className="spacer" />
          {!!total && (
            <>
              <WorldSearch label={t("search")} value={q} update={search} />
              <Menu
                label={t("filter")}
                select={(v) => pick(v as Key)}
                items={(["rtAllIssues", "rtCheck", "rtNote"] as const).map((id) => ({ id, label: t(id) }))}
              >
                {t(filter)}
                <ChevronDown />
              </Menu>
            </>
          )}
        </div>
        {report.truncated && <p className="dl-warn">{t("rtLimited")}</p>}
        {!items.length && (
          <div className="dl-row dl-empty">
            {!total && <Check className="dl-good" />}
            {t(total ? "noResults" : "rtClean")}
          </div>
        )}
        <Windowed key={q + ":" + filter} size={24} label={t("issues")} items={items}>
          {(issue, n) => {
            const { text, speaker } = issueContext(index, issue)
            const block = blocking(issue, options)
            const node = index.scenes.get(issue.sceneId)
            const label = issue.objectiveId
              ? index.objectives.get(issue.objectiveId)?.title
              : node
                ? sceneLabel(node.scene, node.index) + " · " + node.scene.title
                : t("objectives")
            return (
              <div key={n} className="dl-issue">
                {block ? (
                  <LockKeyhole className="dl-danger" aria-label={t("rtCheck")} />
                ) : (
                  <TriangleAlert className="dl-warn" aria-label={t("rtNote")} />
                )}
                <div>
                  <b>
                    {t(issueLabels[issue.code])}
                    {issue.locale ? " · " + issue.locale : ""}
                  </b>
                  <small className="ellipsis" title={label}>
                    {label}
                  </small>
                </div>
                <span className="ellipsis" dir="auto" title={text}>
                  {speaker && <b>{speaker} · </b>}
                  {text || issue.lineId || "—"}
                </span>
                {issue.locale && !issue.objectiveId ? (
                  <Button size="sm" variant="tertiary" onPress={() => localize(issue.locale!, issue.lineId, issue.sceneId)}>
                    {t("runtimeText")}
                    <ArrowUpRight />
                  </Button>
                ) : (
                  <Button size="sm" variant="tertiary" onPress={() => edit(issue)}>
                    {t(issue.locale ? "objLocalize" : "edit")}
                    <ArrowUpRight />
                  </Button>
                )}
              </div>
            )
          }}
        </Windowed>
      </section>
    </>
  )
}
