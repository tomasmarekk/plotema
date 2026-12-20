import { useState } from "react"
import { ListBox } from "@heroui/react"
import { AssetResults } from "./AssetBrowser"
import { useT } from "./i18n"
import type { Asset, Character, Project } from "./model"
import { Feedback, Pager, Search, usePage } from "./ScriptRoster"
import { Popup } from "./ui"
import "./assets.css"

export type PagedLibrary = {
  position: number
  denied: () => void
  uploaded: Set<string>
  storyboard?: ReturnType<typeof import("./shotModel").storyboardEdit>
}
type Person = Pick<Character, "id" | "name" | "color"> & { detail?: string }
type Props = { project: Project; library: PagedLibrary; close: () => void } & (
  | { kind: "cast"; ids: string[]; select: (person: Character) => void }
  | { kind: "image"; current?: string; select: (asset: Asset) => void }
)

export function ShotLibrary(props: Props) {
  const { project, library, close, kind } = props
  const t = useT()
  const label = t(kind === "cast" ? "seCast" : "seImage")
  const [query, search] = useState("")
  const [offset, move] = useState(0)
  const { page, error, retry } = usePage<Person | Asset>(
    project,
    kind === "cast" ? { kind: "page", query, offset } : { kind: "files", imagesOnly: true, query, offset },
    undefined,
    library.denied,
  )
  // Pending uploads don't appear in the server catalog until the scene is saved.
  const pending = project.assets?.filter((a) =>
    library.uploaded.has(a.id) && a.name.toLowerCase().includes(query.trim().toLowerCase()),
  ) ?? []
  const images = page?.rows.filter((row): row is Asset => "mime" in row) ?? []
  const people = page?.rows.filter((row): row is Person => "color" in row) ?? []
  const matches = !offset && pending.length ? [...pending, ...images] : images
  return (
    <Popup title={label} close={close}>
      <Search label={label} query={query} search={(text) => { search(text); move(0) }} />
      <div className="se-catalog" key={JSON.stringify([query, offset])}>
        {!page || !(props.kind === "cast" ? people : matches).length ? (
          <Feedback empty={!!page} error={error} retry={retry} />
        ) : props.kind === "image" ? (
          <AssetResults matches={matches} selected={props.current} select={props.select} />
        ) : (
          <ListBox
            aria-label={label}
            disabledKeys={props.ids}
            onAction={(key) => {
              const person = people.find((row) => row.id === key)
              if (person) props.select({ id: person.id, name: person.name, color: person.color, description: "" })
            }}
          >
            {people.map((c) => (
              <ListBox.Item id={c.id} key={c.id} textValue={c.name}>
                <i aria-hidden style={{ backgroundColor: c.color }} />
                <span className="ellipsis" dir="auto">{c.name}</span>
                <small className="ellipsis" dir="auto">{c.detail || c.id}</small>
              </ListBox.Item>
            ))}
          </ListBox>
        )}
      </div>
      {page && <Pager roster offset={page.offset} step={page.pageSize} count={page.matches} move={move} />}
    </Popup>
  )
}
