import {
  fold,
  type Bookmark,
  type BookmarkFolder,
  type BookmarksData,
  type Destination,
  type Target,
} from "./navigation.ts"

export const folderLimit = 128
export const bookmarkLimit = 1000
// Folder IDs use the project's ASCII ID alphabet. Empty means unfiled.
export const allFolders = "$all"
export const unavailable = "$missing"

export function bookmarkFor(items: Bookmark[], target: Target) {
  return items.find((b) => b.kind === target.kind && b.targetId === target.targetId)
}

// Keep local edits, but never revert an untouched field when another tab saved first.
export function refreshDraft(draft: Bookmark, prior?: Bookmark, saved?: Bookmark) {
  if (!saved) return draft
  return {
    ...draft,
    id: saved.id,
    folderId: draft.folderId === (prior?.folderId ?? "") ? saved.folderId : draft.folderId,
    label: draft.label === (prior?.label ?? "") ? saved.label : draft.label,
    note: draft.note === (prior?.note ?? "") ? saved.note : draft.note,
  }
}

export function folderProblem(folders: BookmarkFolder[], draft: BookmarkFolder) {
  const name = draft.name.trim()
  if (!name || [...name].length > 64 || /\p{Cc}/u.test(name)) return "bmInvalidFolder"
  if (folders.some((f) => f.id !== draft.id && f.name.trim().toLowerCase() === name.toLowerCase()))
    return "bmInvalidFolder"
  if (folders.length >= folderLimit && !folders.some((f) => f.id === draft.id)) return "bmFolderCap"
}

export function bookmarkProblem(data: BookmarksData, draft: Bookmark) {
  const label = draft.label.trim()
  if (
    [...label].length > 128 ||
    /\p{Cc}/u.test(label) ||
    [...draft.note].length > 4096 ||
    /\p{Cc}/u.test(draft.note.replace(/[\t\n\r]/g, ""))
  )
    return "bmInvalidBookmark"
  if (data.items.length >= bookmarkLimit && !data.items.some((b) => b.id === draft.id)) return "bmItemCap"
  if (draft.folderId && !data.folders.some((f) => f.id === draft.folderId)) return "bmFolderGone"
}

export function exceedsLimit({ items, folders }: BookmarksData) {
  return new TextEncoder().encode(JSON.stringify({ folders, items })).length > 2 * 1024 * 1024
}

export function putFolder(data: BookmarksData, draft: BookmarkFolder) {
  const folder = { ...draft, name: draft.name.trim() }
  const folders = data.folders.some((f) => f.id === folder.id)
    ? data.folders.map((f) => (f.id === folder.id ? folder : f))
    : [...data.folders, folder]
  return { ...data, folders }
}

export function removeFolder(data: BookmarksData, id: string) {
  if (!data.folders.some((f) => f.id === id)) return data
  const folders = data.folders.filter((f) => f.id !== id)
  const items = data.items.filter((b) => b.folderId !== id)
  for (const b of data.items) if (b.folderId === id) items.push({ ...b, folderId: "" })
  return { ...data, folders, items }
}

// Keep an edited row's position. Moving to a different folder appends to that folder.
export function putBookmark(data: BookmarksData, draft: Bookmark) {
  const item = { ...draft, label: draft.label.trim() }
  const prior = data.items.find((b) => b.id === item.id)
  const items =
    prior?.folderId === item.folderId
      ? data.items.map((b) => (b === prior ? item : b))
      : [...data.items.filter((b) => b !== prior), item]
  return { ...data, items }
}

// The stored list can interleave folders. Swap only with a sibling, preserving all other slots.
export function nudge<T extends { id: string; folderId?: string }>(rows: T[], id: string, step: 1 | -1) {
  const from = rows.findIndex((r) => r.id === id)
  if (from < 0) return rows
  for (let to = from + step; to >= 0 && to < rows.length; to += step) {
    if (rows[to].folderId !== rows[from].folderId) continue
    const next = rows.slice()
    next[to] = rows[from]
    next[from] = rows[to]
    return next
  }
  return rows
}

export type Row = {
  item: Bookmark
  target?: Destination
  folder?: BookmarkFolder
  first: boolean
  last: boolean
}

export function bookmarkIndex(data: BookmarksData, resolve: (t: Target) => Destination | undefined) {
  const folders = new Map(data.folders.map((f) => [f.id, f]))
  const grouped = new Map<string, Row[]>([["", []]])
  for (const id of folders.keys()) grouped.set(id, [])
  const missing: Row[] = []
  for (const item of data.items) {
    const group = grouped.get(item.folderId)!
    const row: Row = {
      item,
      folder: folders.get(item.folderId),
      target: resolve(item),
      first: !group.length,
      last: true,
    }
    if (group.length) group[group.length - 1].last = false
    group.push(row)
    if (!row.target) missing.push(row)
  }
  grouped.set(allFolders, [...grouped.values()].flat())
  grouped.set(unavailable, missing)
  return grouped
}

export function filterBookmarks(
  rows: Row[],
  query: string,
  pageTitle: (page: Destination["page"]) => string,
) {
  const terms = fold(query.trim()).split(/\s+/)
  if (!terms[0]) return rows
  return rows.filter(({ item, target, folder }) => {
    const fields = [
      item.label,
      item.note,
      folder?.name,
      target?.title,
      target?.detail,
      target?.aliases,
      target && pageTitle(target.page),
      item.targetId,
    ]
    const text = fold(fields.join("\n"))
    return terms.every((part) => text.includes(part))
  })
}
