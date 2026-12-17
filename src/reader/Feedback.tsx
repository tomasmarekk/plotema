import { useState } from "react"
import { Button, Modal, TextArea } from "@heroui/react"
import {
  ArrowUpRight,
  CircleHelp,
  Heart,
  MessageSquare,
  Pencil,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react"
import { reactions, type Annotation, type Context, type Reaction, type Words } from "./offline"

export type Feedback = Annotation & { context: Context; locale: string; step: number }
export type Draft = Feedback & { index?: number }

const icons = { comment: MessageSquare, question: CircleHelp, problem: TriangleAlert, highlight: Heart }

function Quote({ note, t }: { note: Feedback; t: Words }) {
  const { context, kind } = note
  return (
    <div className="rd-quote">
      <small>
        {note.step + 1} · <bdi>{context.title}</bdi>
        {note.locale && " · " + note.locale}
        {context.fallback && " · " + t.revSource}
      </small>
      {kind !== "scene" && <blockquote dir="auto">{context.excerpt || t.continue}</blockquote>}
    </div>
  )
}

export function FeedbackList({
  t,
  notes,
  add,
  close,
  edit,
  jump,
  remove,
  busy,
}: {
  t: Words
  notes: Feedback[]
  add: () => void
  close: () => void
  edit: (index: number) => void
  jump: (index: number) => void
  remove: (index: number) => void
  busy: boolean
}) {
  return (
    <aside className="rd-notes" aria-label={t.rdFeedback}>
      <h2>
        <MessageSquare /> {t.rdFeedback} · {notes.length}
        <Button size="sm" variant="ghost" isIconOnly aria-label={t.close} onPress={close}>
          <X />
        </Button>
      </h2>
      <div className="rd-intro">
        <Button size="sm" isDisabled={busy} onPress={add}>
          {t.noteAdd} · {t.scene}
        </Button>
        <p>{t.rdHint}</p>
      </div>
      {notes.map((note, i) => {
        const Tag = icons[note.tag]
        return (
          <section key={i} data-tag={note.tag}>
            <h3>
              <Tag />
              {t[reactions[note.tag]]}
            </h3>
            <Quote note={note} t={t} />
            <p dir="auto">{note.body}</p>
            <div className="rd-actions">
              <Button size="sm" isDisabled={busy} variant="secondary" onPress={() => jump(i)}>
                <ArrowUpRight /> {t.rdVisit}
              </Button>
              <Button
                size="sm"
                isIconOnly
                isDisabled={busy}
                variant="ghost"
                aria-label={t.edit}
                onPress={() => edit(i)}
              >
                <Pencil />
              </Button>
              <Button
                size="sm"
                isIconOnly
                isDisabled={busy}
                variant="ghost"
                aria-label={t.delete}
                onPress={() => remove(i)}
              >
                <Trash2 />
              </Button>
            </div>
          </section>
        )
      })}
    </aside>
  )
}

export function FeedbackForm({
  t,
  draft,
  close,
  save,
}: {
  t: Words
  draft: Draft
  close: () => void
  save: (value: Annotation & { index?: number }) => boolean
}) {
  const [tag, choose] = useState(draft.tag)
  const [body, write] = useState(draft.body)
  const [error, warn] = useState(false)
  const length = Array.from(body).length
  const submit = () => {
    if (!body.trim() || length > 2000) return
    const { index, kind, target } = draft
    if (!save({ index, kind, target, tag, body: body.trim() })) warn(true)
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <Modal.Container placement="center" scroll="inside" size="md">
        <Modal.Dialog className="rd-form">
          <Modal.Header>
            <Modal.Heading>
              {draft.index === undefined ? t.noteAdd : t.edit} ·{" "}
              {draft.kind === "choice" ? t.objChoice : t[draft.kind]}
            </Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            <Quote t={t} note={draft} />
            <div className="rd-actions">
              {(Object.keys(reactions) as Reaction[]).map((key) => {
                const Tag = icons[key]
                return (
                  <Button
                    size="sm"
                    key={key}
                    variant={tag === key ? "secondary" : "ghost"}
                    aria-pressed={tag === key}
                    onPress={() => choose(key)}
                  >
                    <Tag />
                    {t[reactions[key]]}
                  </Button>
                )
              })}
            </div>
            <TextArea
              autoFocus
              aria-label={t.noteBody}
              placeholder={t.noteBody}
              rows={5}
              dir="auto"
              value={body}
              onChange={(e) => {
                write(e.target.value)
                warn(false)
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  submit()
                }
              }}
            />
            <small className="rd-count" data-over={length > 2000 || undefined}>
              {length} / 2000
            </small>
            {error && <p role="alert">{t.rdCapacity}</p>}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="ghost" onPress={close}>
              {t.cancel}
            </Button>
            <Button isDisabled={!body.trim() || length > 2000} onPress={submit}>
              {t.save}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

export function ConfirmFeedback({
  t,
  text,
  label,
  close,
  confirm,
}: {
  t: Words
  text: string
  label: string
  close: () => void
  confirm: () => void
}) {
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <Modal.Container placement="center" size="sm">
        <Modal.Dialog className="rd-form">
          <Modal.Header>
            <Modal.Heading>{text}</Modal.Heading>
          </Modal.Header>
          <Modal.Footer>
            <Button variant="ghost" onPress={close}>
              {t.cancel}
            </Button>
            <Button variant="danger" onPress={confirm}>
              {label}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
