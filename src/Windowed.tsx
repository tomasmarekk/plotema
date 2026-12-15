import { useState, type ReactNode } from "react"
import { Pagination } from "@heroui/react"

// Keep long runs and large projects usable without mounting an editor for
// every variable or a button for every step in the entire replay.
export function Windowed<T>({
  items,
  label,
  size,
  last,
  initialIndex = 0,
  cursor,
  children,
}: {
  items: T[]
  label: string
  size: number
  last?: boolean
  initialIndex?: number
  cursor?: { index: number; select: (first: T) => void }
  children: (item: T, index: number) => ReactNode
}) {
  const maximum = Math.max(0, Math.ceil(items.length / size) - 1)
  const [offset, set] = useState(() => Math.max(0, Math.floor(initialIndex / size)))
  const page = cursor
    ? Math.max(0, Math.min(maximum, Math.floor(cursor.index / size)))
    : last
      ? Math.max(0, maximum - offset)
      : Math.min(maximum, offset)
  const start = page * size
  const range = (n: number) => n * size + 1 + "–" + Math.min(items.length, (n + 1) * size)
  const go = (n: number) => (cursor ? cursor.select(items[n * size]) : set(last ? maximum - n : n))
  return (
    <>
      {maximum > 0 && (
        <Pagination aria-label={label} size="sm" className="play-pages">
          <Pagination.Summary aria-live="polite">
            {range(page)} / {items.length}
          </Pagination.Summary>
          <Pagination.Content>
            <Pagination.Item>
              <Pagination.Previous
                type="button"
                aria-label={label + " · " + range(Math.max(0, page - 1))}
                isDisabled={page === 0}
                onPress={() => go(page - 1)}
              >
                <Pagination.PreviousIcon />
              </Pagination.Previous>
            </Pagination.Item>
            <Pagination.Item>
              <Pagination.Next
                type="button"
                aria-label={label + " · " + range(Math.min(maximum, page + 1))}
                isDisabled={page === maximum}
                onPress={() => go(page + 1)}
              >
                <Pagination.NextIcon />
              </Pagination.Next>
            </Pagination.Item>
          </Pagination.Content>
        </Pagination>
      )}
      {items.slice(start, start + size).map((item, index) => children(item, start + index))}
    </>
  )
}
