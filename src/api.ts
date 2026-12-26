import { invoke, isTauri } from "@tauri-apps/api/core"
import type { Format, Summary } from "./model"

export const desktop = isTauri()
export type TeamUser = { username: string; displayName: string; role: "admin" | "editor" | "reviewer" }
export type Session = {
  authenticated: boolean
  sourceAvailable: boolean
  named?: boolean
  managed?: boolean
  user?: TeamUser
}
// Bind commands in this tab to the identity that opened the document. Another
// tab may replace the shared cookie without replacing this tab's work.
let actor: string | undefined
export function bindSession(session: Session) {
  actor = session.user?.username
}
export function mediaLibraryKey(projectId: string) {
  return JSON.stringify([actor ?? null, projectId])
}
export type Failure = { code: string; message: string }

function notAdmitted(response: Response, value: Failure | undefined) {
  return response.status === 503 &&
    value?.code === "storage" &&
    response.headers.get("Plotema-Admission") === "rejected" &&
    response.headers.get("Retry-After") === "1"
}

async function request<T>(
  path: string,
  data?: unknown,
  retryRejected = false,
  signal?: AbortSignal,
): Promise<T> {
  const username = actor
  // Freeze the original body. An editor can keep typing while a save is pending.
  const options: RequestInit =
    data === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }
  for (let attempt = 0; ; attempt++) {
    const response = await fetch("/api/" + path, { ...options, signal })
    const value = await response.json()
    if (response.ok) return value
    // A generic 503, network failure or lost response could follow a commit.
    // Only this server's admission gate can prove it never dispatched a write.
    if (retryRejected && attempt === 0 && notAdmitted(response, value)) {
      await new Promise((resolve) => setTimeout(resolve, 1000 + Math.random() * 350))
      if (actor === username) continue
    }
    if (response.status === 401 && (path === "call" || path === "test-import" || path === "logout"))
      window.dispatchEvent(new Event("expired"))
    throw value
  }
}
export const session = (): Promise<Session> =>
  desktop ? Promise.resolve({ authenticated: true, sourceAvailable: false }) : request<Session>("session")
export const login = (password: string, username?: string) =>
  request<Session>("login", { password, username })
export const logout = () => request<Session>("logout", { username: actor })

export const scriptUploadLimit = 1024 ** 3 + 64 * 1024

export type ScriptImportPreview = {
  id: string
  title: string
  scenes: number
  lines: number
  choices: number
  assets: number
  media?: { files: number; bytes: number }
}

// Keep the upload, its confirmation and any recovery checks bound to the
// original account even if another tab changes the session cookie.
export function scriptImport(file: File) {
  const username = actor
  const token = crypto.randomUUID()
  const upload = new AbortController()
  let submitted = false
  let uncertain = false
  function checkUser() {
    if (actor !== username) throw { code: "unauthorized" }
  }
  async function send<T>(action: "chunk" | "preview" | "apply" | "receipt" | "cancel", offset = 0): Promise<T> {
    checkUser()
    const headers: Record<string, string> = {
      "Content-Type": "application/octet-stream",
      "Plotema-Import": token,
      "Plotema-Action": action,
    }
    if (username) headers["Plotema-User"] = username
    if (action === "chunk") {
      headers["Plotema-Offset"] = String(offset)
      headers["Plotema-Size"] = String(file.size)
    }
    const response = await fetch("/api/script-import", {
      method: "POST",
      headers,
      body: action === "chunk" ? file.slice(offset, offset + chunkSize) : undefined,
      signal: action === "cancel" ? undefined : upload.signal,
      keepalive: action === "cancel",
    })
    checkUser()
    if (response.status === 401) {
      if (action !== "cancel") window.dispatchEvent(new Event("expired"))
      throw { code: "unauthorized" }
    }
    const value = await response.json()
    checkUser()
    if (notAdmitted(response, value)) throw { code: "conflict" }
    if (!response.ok) throw value
    return value
  }
  const chunkSize = 4 * 1024 * 1024
  return {
    async preview(progress: (offset: number) => void) {
      for (let offset = 0; offset < file.size; offset += chunkSize) {
        const result = await send<{ offset: number }>("chunk", offset)
        if (result.offset !== Math.min(offset + chunkSize, file.size)) throw { code: "invalid" }
        progress(result.offset)
      }
      return send<ScriptImportPreview>("preview")
    },
    cancel() {
      if ((submitted && !uncertain) || upload.signal.aborted) return false
      upload.abort()
      void send("cancel").catch(() => {})
      return true
    },
    async apply(id: string) {
      // Only a definitive rejection permits starting over. Never repeat an
      // ambiguous write. Its result can be located by the preview's copy ID.
      if (submitted) return
      submitted = true
      try {
        const result = await send<{ id: string }>("apply")
        if (result.id !== id) throw new Error()
      } catch (error) {
        const rejected = ["conflict", "forbidden", "invalid", "missing_asset", "not_found", "unauthorized"]
        if (rejected.includes((error as Failure)?.code)) {
          submitted = false
          throw error
        }
        uncertain = true
      }
    },
    async find(id: string) {
      checkUser()
      if (uncertain) {
        // The preview ID alone could belong to a competing creation.
        const receipt = await send<{ id: string | null }>("receipt")
        if (receipt.id !== id) return
        uncertain = false
      }
      const rows = await call<Summary[]>("list")
      checkUser()
      return rows.find((row) => row.id === id && row.paged)
    },
  }
}

export function call<T>(action: string, payload: unknown = {}, signal?: AbortSignal): Promise<T> {
  const path = action === "storyTestImportPreview" || action === "storyTestImport" ? "test-import" : "call"
  return desktop
    ? invoke<T>("call", { action, payload })
    : request<T>(
        path,
        { action, payload, username: actor },
        action === "saveParagraph" ||
          action === "saveScriptTranslations" ||
          action === "saveScriptTiming" ||
          action === "saveScriptScene" ||
          action === "placeScriptScene" ||
          action === "saveScriptChoice" ||
          action === "saveScriptCharacter" ||
          action === "saveScriptArc" ||
          action === "saveScriptRelationship" ||
          action === "saveScriptStoryline",
        signal,
      )
}

// Each supported revision action has a durable receipt. Only repeat this request when its
// response was lost. Permission, validation and conflict errors are final.
export async function commitScriptRevision<T>(
  action: "draftApply" | "recordingApply" | "recordingAudioLink" | "expandScript" | "compactScript" | "restoreScriptRevision" | "saveScriptAsset" | "saveScriptLinks" | "addScriptAssets" | "removeScriptAsset" | "alternateApply" | "applyScriptReplace" | "applyScriptDialogue" | "applyScriptApproval" | "saveScriptLineFields" | "saveScriptTerm" | "applyScriptPaste" | "saveScriptWorld" | "applyScriptCast" | "applyScriptMerge" | "applyScriptName" | "castCopyApply" | "worldCopyApply" | "saveScriptCards" | "saveScriptStoryline" | "saveScriptSetup" | "saveScriptPresence" | "applyScriptReview" | "applyScriptWorkbook" | "applyScriptInsert" | "applyScriptSplit" | "applyScriptRoute" | "applyScriptXliff" | "applyScriptTranslationCsv" | "reviewUpdate",
  payload: { id: string; revision: number; requestId: string } & (
    { fromRevision?: number; recordingSessionId?: string; project?: import("./model").Project } |
    { sessionId: string; version: number; lineIds: string[] } |
    { sessionId: string; version: number; readIds: string[]; fit: boolean } |
    { query: import("./findModel").Query; selection: import("./findModel").Selection } |
    { fields: import("./model").LineField[] } |
    { locale: string; term: import("./model").GlossaryTerm } |
    { locale: string; removeId: string } |
    { lineIds: string[]; change: import("./ScriptDialogueActions").DialogueChange } |
    { locale: string; filter: import("./runtimeText").RuntimeFilter; selected?: string[]; expected: number } |
    { data: string; cells: string[]; overrides: string[] } |
    { locale: string; text: string; selected: import("./localization").Unit[]; overrides: import("./localization").Unit[] } |
    import("./draftModel").Request |
    import("./GridPaste").ScriptPaste |
    import("./pasteModel").PasteInsert |
    Parameters<import("./sceneInsert").ApplyInsert>[1] |
    import("./sceneSplit").ScriptSplitWrite |
    import("./ScriptWorld").WorldEdit |
    import("./castSheetModel").CastWrite |
    import("./castMergeModel").CastPlan |
    import("./castNameModel").Edits |
    import("./scriptCardsModel").CardWrite |
    ReturnType<typeof import("./conversations").conversationPatch> |
    { storylineId?: string; change: { kind: string } } |
    import("./scriptSetupModel").SetupWrite |
    import("./scriptPresenceModel").Listing |
    Parameters<import("./sceneReview").ApplyReview>[1] |
    ({ paged: true } & (import("./castCopyModel").CopyPlan | import("./worldCopyModel").Plan)) |
    { paged: true; picks: import("./alternateModel").AlternatePick[] } |
    { assetId: string; name: string; description: string } |
    { assets: import("./model").Asset[] } | { assetId: string; expected: number } |
    import("./PagedLinks").LinkWrite
  ),
) {
  const username = actor
  try {
    return await call<T>(action, payload)
  } catch (error) {
    if (desktop || !(error instanceof Error) || username !== actor) throw error
    return call<T>(action, payload)
  }
}

// Keep the same receipt if the user retries after both replies were lost.
// A different version, selection, timing option or actor starts a new edit.
export function revisionCommitter() {
  let pending: { key: string; requestId: string } | undefined
  return function submit<T>(
    action: "draftApply" | "recordingApply" | "recordingAudioLink" | "saveScriptTerm",
    payload: { id: string; revision: number } & Record<string, unknown>,
  ) {
    const key = JSON.stringify([actor, action, payload])
    if (pending?.key !== key) pending = { key, requestId: crypto.randomUUID() }
    return commitScriptRevision<T>(action, { ...payload, requestId: pending.requestId })
  }
}

// Reader coordinates belong to one revision. A thread, draft or conflict
// may point to a scene that another editor moved to a different page.
export async function latestScene(id: string, sceneId: string) {
  const page = await call<{
    revision: number
    rows: { id: string; position: number }[]
  }>("scriptPage", { id, locate: sceneId })
  const row = page.rows.find((r) => r.id === sceneId)
  if (!row) throw { code: "conflict" }
  const content = await call<import("./draftJournal").SceneContent>("scriptScene", {
    id,
    sceneId,
    revision: page.revision,
    position: row.position,
  })
  return { ...content, position: row.position }
}

// Preparation is optional. A slow or unavailable worker must never hold up
// typing, suppress a save, or change how actual write errors are reported.
export function prepareScriptEdit(id: string, revision: number) {
  void call("prepareScriptEdit", { id, revision }).catch(() => {})
}

function downloadName(title: string, format: string) {
  return (title.replace(/[<>:"/\\|?*]/g, "_").slice(0, 120) || "Plotema") + "." + format
}

// Keep verified UTF-8 parts in the browser. The desktop save dialog takes
// one string, so only that path needs to join the whole export.
export function textParts(format: "csv" | "txt") {
  const parts: (string | Uint8Array<ArrayBuffer>)[] = []
  const encoder = new TextEncoder()
  return {
    append(text: string) {
      const bytes = encoder.encode(text)
      parts.push(desktop ? text : bytes)
      return bytes.byteLength
    },
    save(title: string) {
      return desktop
        ? download(title, format, parts.join(""))
        : downloadBlob(downloadName(title, format), new Blob(parts, { type: "application/octet-stream" }))
    },
  }
}

export async function download(
  title: string,
  format:
    | Format
    | "txt"
    | "plotema"
    | "plotema-template.json"
    | "plotemastory"
    | "plotemaupdate"
    | "html"
    | "svg"
    | "pdf"
    | "vtt"
    | "srt"
    | "xlf"
    | "wav"
    | "zip"
    | "xlsx"
    | "docx",
  content: string,
) {
  const filename = downloadName(title, format)
  if (desktop) return invoke<boolean>("download", { filename, content })
  const binary = {
    pdf: "application/pdf",
    wav: "audio/wav",
    zip: "application/zip",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  }
  let blob: Blob
  if (format === "pdf" || format === "wav" || format === "zip" || format === "xlsx" || format === "docx") {
    const raw = atob(content)
    const bytes = new Uint8Array(raw.length)
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
    blob = new Blob([bytes], { type: binary[format] })
  } else {
    blob = new Blob([content], {
      type:
        format === "vtt"
          ? "text/vtt;charset=utf-8"
          : format === "svg"
            ? "image/svg+xml;charset=utf-8"
            : "application/octet-stream",
    })
  }
  return downloadBlob(filename, blob)
}

export function downloadScript(title: string, pages: Blob[], includeMedia = false) {
  const name = downloadName(title, includeMedia ? "plotema-media.jsonl" : "jsonl")
  return downloadBlob(name, new Blob(pages, { type: "application/octet-stream" }))
}

function downloadBlob(filename: string, blob: Blob) {
  const link = document.createElement("a")
  link.href = URL.createObjectURL(blob)
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  return true
}
