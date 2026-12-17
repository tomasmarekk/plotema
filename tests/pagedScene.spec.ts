import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"

const script = [
  {
    format: "plotema-script/1",
    sceneCount: 2,
    project: {
      id: "salt",
      revision: 0,
      updatedAt: 0,
      title: "Salt Line",
      scenes: [],
      characters: [
        { id: "dan", name: "Daniel", description: "", color: "#22aa88" },
        {
          id: "mara",
          name: "Mara",
          description: "",
          color: "#926dcc",
          profile: { aliases: "Captain, Reed" },
        },
      ],
    },
  },
  {
    id: "quay",
    title: "A borrowed signal",
    status: "review",
    heading: "EXT. HARBOUR – NIGHT",
    synopsis: "A signal from a ship missing for seventeen years interrupts the watch.",
    notes: "Keep the radio off camera.",
    blocks: [
      {
        id: "start",
        kind: "action",
        speaker: "",
        text: "Across the empty harbour, three lights flicker on the breakwater. Daniel checks his watch.",
      },
      {
        id: "radio",
        kind: "dialogue",
        speaker: "dan",
        text: "Is anyone still out there?",
        meta: { voice: "recorded", translations: { de: { text: "Ist da noch jemand?", status: "final" } } },
      },
      { id: "end", kind: "action", speaker: "", text: "A voice answers through the static." },
    ],
    choices: [{ id: "board", label: "Take the ferry", target: "deck", condition: "", effect: "" }],
  },
  {
    id: "deck",
    title: "On deck",
    status: "draft",
    heading: "",
    synopsis: "",
    notes: "",
    blocks: [],
    choices: [],
  },
]
  .map((item) => JSON.stringify(item))
  .join("\n")

test.use({ pagedScript: script, managed: true, trace: "off", video: "off", screenshot: "off" })
const writer = (page: Page) => page.getByRole("dialog", { name: "Edit scene", exact: true })
async function open(page: Page) {
  await button(page, "Salt Line").click()
  await button(page, "Edit scene").click()
  await expect(writer(page).getByLabel("Action 1", { exact: true })).toBeVisible()
}
async function api(page: Page, action: string, payload: unknown) {
  const origin = new URL(page.url()).origin
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, payload, username: users.admin.username },
  })
  expect(response.status()).toBe(200)
  return response.json()
}
const location = { id: "salt", position: 0, sceneId: "quay" }
const read = (page: Page, revision: number) => api(page, "scriptScene", { ...location, revision })

test("write, recast by alias, reorder and reopen a paged scene", async ({ page, signIn }) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  const line = dialog.getByLabel("Dialogue 2", { exact: true })
  await expect(button(dialog, "Daniel")).toBeEnabled()
  if (process.env.PLOTEMA_PAGE_SHOTS) {
    await page.mouse.move(1, 1)
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/writer.png", animations: "disabled" })
  }
  await button(dialog, "Daniel · Lines 1").click()
  await expect(line).toBeFocused()
  await line.press("F2")
  const search = page.getByLabel("Find a speaker by name, alias or ID")
  await search.fill("Reed")
  await search.press("Enter")
  await expect(button(dialog, "Mara")).toBeVisible()
  await expect(dialog.locator(".sw-stats")).toContainText("Pickup1")
  await expect(dialog.locator(".sw-stats")).toContainText("Translations1")
  await line.press("End")
  await page.keyboard.press("Enter")
  const reply = dialog.getByLabel("Dialogue 3", { exact: true })
  await expect(reply).toBeFocused()
  await page.keyboard.type("The channel is open.")
  await page.keyboard.press("Alt+ArrowDown")
  await expect(dialog.getByLabel("Dialogue 4", { exact: true })).toHaveValue("The channel is open.")
  await page.keyboard.press("Control+z")
  await expect(reply).toHaveValue("The channel is open.")
  await dialog.getByLabel("Scene title").fill("The answering light")
  await dialog.getByLabel("Synopsis").fill("An old ship calls back.")
  await dialog.getByLabel("Notes").fill("Hold for the bell.")
  await page.keyboard.press("Control+s")
  await expect(dialog.getByText("Revision 2", { exact: true })).toBeVisible()
  const { scene } = await read(page, 2)
  expect(scene.title).toBe("The answering light")
  expect(scene.notes).toBe("Hold for the bell.")
  expect(scene.synopsis).toBe("An old ship calls back.")
  expect(scene.blocks[1]).toMatchObject({
    id: "radio",
    speaker: "mara",
    meta: { voice: "pickup", translations: { de: { status: "review" } } },
  })
  expect(scene.blocks[2].text).toBe("The channel is open.")
  expect(scene.choices[0].target).toBe("deck")
  await button(dialog, "Read script").click()
  await expect(page.locator(".read-chapter")).toContainText("The channel is open.")
  await button(page, "Take the ferry").click()
  await expect(page.locator(".pg-tools")).toContainText("On deck")
  await button(page, "Edit scene").click()
  await button(dialog, "New paragraph").click()
  await page.keyboard.type("A bell rings.")
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 3", { exact: true })).toBeVisible()
  await page.reload()
  await button(page, "Salt Line").click()
  await button(page, "Take the ferry").click()
  await expect(page.locator(".read-chapter")).toContainText("A bell rings.")
})

test("typing through a delayed save and cancelling a removal both preserve the draft", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  let release!: () => void, received!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const pending = new Promise<void>((resolve) => {
    received = resolve
  })
  await page.route("**/api/call", async (route) => {
    if (route.request().postDataJSON().action !== "saveScriptScene") return route.continue()
    const response = await route.fetch()
    received()
    await waiting
    await route.fulfill({ response })
  })
  const line = dialog.getByLabel("Dialogue 2", { exact: true })
  await line.fill("A first transmission.")
  await line.press("Control+s")
  await pending
  await line.fill("A second transmission.")
  release()
  await expect(dialog.getByText("Revision 2", { exact: true })).toBeVisible()
  await expect(line).toHaveValue("A second transmission.")
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 3", { exact: true })).toBeVisible()
  await line.focus()
  await button(dialog, "Delete").click()
  await button(dialog, "Save").click()
  await button(page, "Keep editing").click()
  await button(dialog, "Undo").click()
  await expect(line).toHaveValue("A second transmission.")
  await button(dialog, "Delete").click()
  await button(dialog, "Save").click()
  await button(page, "Save changes").click()
  await expect(dialog.getByText("Revision 4", { exact: true })).toBeVisible()
  expect((await read(page, 4)).scene.blocks.map((b: { id: string }) => b.id)).toEqual(["start", "end"])
  await dialog.getByLabel("Action 1", { exact: true }).fill("Not yet.")
  await page.keyboard.press("Escape")
  await button(page, "Keep editing").click()
  await expect(dialog.getByLabel("Action 1", { exact: true })).toHaveValue("Not yet.")
})

function editDeck(page: Page, revision: number, title: string) {
  return api(page, "saveScriptScene", {
    id: "salt",
    position: 1,
    sceneId: "deck",
    revision,
    title,
    heading: "",
    synopsis: "",
    notes: "",
    removed: [],
    blocks: [{ id: "bell", kind: "action", insert: revision === 1, speaker: "", text: title + "." }],
  })
}

test("writing across independent updates keeps the peer's scene and refreshes the reader", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  const line = dialog.getByLabel("Dialogue 2", { exact: true })
  await line.fill("Who is on watch?")
  await editDeck(page, 1, "The tide turns")
  await line.press("Control+s")
  await expect(dialog.getByText("Revision 3", { exact: true })).toBeVisible()
  await expect(dialog.getByText("Other scenes updated")).toBeVisible()
  await expect(line).toHaveValue("Who is on watch?")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/synced.png", animations: "disabled" })
  await page.setViewportSize({ width: 390, height: 780 })
  await expect(dialog.getByRole("status", { name: "Other scenes updated" })).toBeVisible()
  expect(
    await dialog.locator(".sw-head").evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1)
  await page.setViewportSize({ width: 1440, height: 960 })
  await line.fill("Are you still on watch?")
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 4", { exact: true })).toBeVisible()
  // A peer can also save after our receipt but before we return to the reader.
  await editDeck(page, 4, "High water")
  await button(dialog, "Read script").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 5")
  await expect(page.locator(".pg-list")).toContainText("High water")
  await expect(page.locator(".read-chapter")).toContainText("Are you still on watch?")
  await button(page, "Take the ferry").click()
  await expect(page.locator(".read-chapter")).toContainText("High water.")
})

test("a quick correction keeps its focus and updates the directory after an independent save", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await button(page, "Salt Line").click()
  const chapter = page.locator(".read-chapter")
  await button(chapter, "Edit paragraph · 2").click()
  const correction = page.getByRole("dialog", { name: "Edit paragraph", exact: true })
  await correction.getByRole("textbox").fill("Who sent the signal?")
  await editDeck(page, 1, "The bell rings")
  await button(correction, "Save changes").click()
  await expect(correction).not.toBeVisible()
  await expect(page.locator(".pg-head")).toContainText("Other scenes updated")
  await expect(page.locator(".pg-list")).toContainText("The bell rings")
  await expect(chapter.locator('[data-current-line="true"]')).toContainText("Who sent the signal?")
  const { scene } = await read(page, 3)
  expect(scene.blocks[1].meta).toMatchObject({ voice: "pickup", translations: { de: { status: "review" } } })
  await button(page, "Take the ferry").click()
  await expect(chapter).toContainText("The bell rings.")
})

test("two signed-in writers keep their drafts through revocation and rejoin", async ({
  page,
  browser,
  signIn,
}) => {
  await signIn(page, "admin")
  async function grant(allow: boolean) {
    const { version } = await api(page, "projectAccess", { id: "salt" })
    await api(page, "updateProjectAccess", {
      id: "salt",
      owner: users.admin.username,
      version,
      members: allow ? [{ username: users.editor.username, access: "editor" }] : [],
    })
  }
  await grant(true)
  const editor = await browser.newPage()
  try {
    await signIn(editor, "editor")
    await open(page)
    const first = writer(page)
    const question = first.getByLabel("Dialogue 2", { exact: true })
    await question.fill("Can you hear the bell?")
    await button(editor, "Salt Line").click()
    await button(editor, "Take the ferry").click()
    await expect(editor.locator(".pg-tools")).toContainText("On deck")
    await button(editor, "Edit scene").click()
    const second = writer(editor)
    await button(second, "New paragraph").click()
    const action = second.getByLabel("Action 1", { exact: true })
    await action.fill("A bell sounds.")
    await button(second, "Save").click()
    await expect(second.getByText("Revision 2", { exact: true })).toBeVisible()
    await button(first, "Save").click()
    await expect(first.getByText("Revision 3", { exact: true })).toBeVisible()
    await expect(first.getByText("Other scenes updated")).toBeVisible()

    await action.fill("A bell sounds twice.")
    await grant(false)
    await button(second, "Save").click()
    await expect(second.getByRole("alert")).toContainText("You no longer have permission")
    await expect(action).toHaveValue("A bell sounds twice.")
    const deck = { id: "salt", sceneId: "deck", position: 1 }
    const denied = await api(page, "scriptScene", { ...deck, revision: 3 })
    expect(denied.scene.blocks[0].text).toBe("A bell sounds.")
    await grant(true)
    await button(second, "Save").click()
    await expect(second.getByText("Revision 4", { exact: true })).toBeVisible()
    await expect(second.getByText("Other scenes updated")).toBeVisible()
    await expect(second.getByRole("alert")).toHaveCount(0)
    await button(first, "Read script").click()
    await expect(page.locator(".read-chapter")).toContainText("Can you hear the bell?")
    await button(page, "Take the ferry").click()
    await expect(page.locator(".read-chapter")).toContainText("A bell sounds twice.")
  } finally {
    await editor.close()
  }
})

test("compare concurrent wording without overwriting a different paragraph", async ({ page, signIn }) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  const line = dialog.getByLabel("Dialogue 2", { exact: true })
  await line.fill("My new question")
  await api(page, "saveParagraph", { ...location, revision: 1, lineId: "radio", text: "Their new question" })
  await api(page, "saveParagraph", { ...location, revision: 2, lineId: "end", text: "Their new action" })
  await button(dialog, "Save").click()
  const comparison = page.getByRole("dialog", { name: "Merge changes", exact: true })
  await expect(comparison).toContainText("My new question")
  await expect(comparison).toContainText("Their new question")
  await expect(button(comparison, "Keep editing")).toBeDisabled()
  await button(comparison, "Keep mine").click()
  await button(comparison, "Keep editing").click()
  await expect(line).toHaveValue("My new question")
  await expect(dialog.getByLabel("Action 3", { exact: true })).toHaveValue("Their new action")
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 4", { exact: true })).toBeVisible()
  const { scene } = await read(page, 4)
  expect(scene.blocks[1].text).toBe("My new question")
  expect(scene.blocks[2].text).toBe("Their new action")
})

test("compact light layout preserves text through a failed request, retry and split", async ({
  page,
  signIn,
}) => {
  await page.addInitScript(() => localStorage.setItem("preferences", JSON.stringify({ theme: "light" })))
  await page.setViewportSize({ width: 680, height: 640 })
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light")
  await expect(dialog.locator("aside")).toHaveCount(0)
  const text = dialog.getByLabel("Action 1", { exact: true })
  await text.fill("A bell. Silence.")
  await text.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(7, 8))
  await text.press("Enter")
  const next = dialog.getByLabel("Action 2", { exact: true })
  await expect(next).toHaveValue("Silence.")
  await next.press("Tab")
  const speech = dialog.getByLabel("Dialogue 2", { exact: true })
  await expect(speech).toHaveValue("Silence.")
  await speech.press("End")
  await speech.press("Shift+Enter")
  await page.keyboard.insertText("静かな夜")
  const expected = "Silence.\n静かな夜"
  await expect(speech).toHaveValue(expected)
  await page.route("**/api/call", (route) => route.abort(), { times: 1 })
  await button(dialog, "Save").click()
  await expect(dialog.getByRole("alert")).toBeVisible()
  await expect(speech).toHaveValue(expected)
  await button(dialog, "Save").click()
  await expect(dialog.getByRole("alert")).toHaveCount(0)
  await expect(button(dialog, "Save")).toBeDisabled()
  await expect.poll(async () => (await api(page, "list", {}))[0].revision).toBe(2)
  const { scene } = await read(page, 2)
  expect(scene.blocks[0].text).toBe("A bell.")
  expect(scene.blocks[1].text).toBe(expected)
  await page.setViewportSize({ width: 390, height: 700 })
  const tools = dialog.locator(".sw-tools")
  await expect
    .poll(() =>
      tools.evaluate((el) => {
        const buttons = Array.from(el.querySelectorAll("button"))
        const centers = buttons.map((button) => {
          const { top, height } = button.getBoundingClientRect()
          return top + height / 2
        })
        return (
          buttons.length === 5 &&
          el.scrollWidth <= el.clientWidth + 1 &&
          Math.max(...centers) - Math.min(...centers) < 1
        )
      }),
    )
    .toBe(true)
  await button(dialog, "Scene details").click()
  await expect(dialog.getByLabel("Scene title")).toBeVisible()
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
})

test("preparing an edit is optional and only starts when writing", async ({ page, signIn }) => {
  await signIn(page, "admin")
  const requests: unknown[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action !== "prepareScriptEdit") return route.continue()
    requests.push(payload)
    return route.fulfill({ status: 503, json: { code: "busy", message: "Try later" } })
  })
  await button(page, "Salt Line").click()
  const chapter = page.locator(".read-chapter")
  await expect(chapter).toContainText("Is anyone still out there?")
  expect(requests).toHaveLength(0)
  await button(chapter, "Edit paragraph · 2").click()
  const correction = page.getByRole("dialog", { name: "Edit paragraph", exact: true })
  await expect.poll(() => requests).toEqual([{ id: "salt", revision: 1 }])
  await correction.getByRole("textbox").fill("Where is the ferry?")
  await button(correction, "Save changes").click()
  await expect(chapter).toContainText("Where is the ferry?")
  await button(page, "Edit scene").click()
  await expect
    .poll(() => requests)
    .toEqual([
      { id: "salt", revision: 1 },
      { id: "salt", revision: 2 },
    ])
  const dialog = writer(page)
  await dialog.getByLabel("Action 1", { exact: true }).fill("The signal returns.")
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 3", { exact: true })).toBeVisible()
  const { scene } = await read(page, 3)
  expect(scene.blocks[0].text).toBe("The signal returns.")
  expect(scene.blocks[1].text).toBe("Where is the ferry?")
})

test("reviewers discuss a paged line with its editor without gaining write access", async ({
  page,
  browser,
  signIn,
}) => {
  await signIn(page, "admin")
  const { version } = await api(page, "projectAccess", { id: "salt" })
  await api(page, "updateProjectAccess", {
    id: "salt",
    owner: users.admin.username,
    version,
    members: [{ username: users.reviewer.username, access: "reviewer" }],
  })
  const reader = await browser.newPage()
  try {
    await signIn(reader, "reviewer")
    await button(reader, "Salt Line").click()
    await expect(reader.locator(".read-chapter")).toContainText("Is anyone still out there?")
    await expect(button(reader, "Edit scene")).toHaveCount(0)
    await expect(button(reader, "Script order")).toHaveCount(0)
    await expect(reader.locator(".pg-edit-paragraph")).toHaveCount(0)
    await button(reader, "Comments").click()
    const panel = reader.locator(".review-panel")
    await button(reader, "Comment on line 2").click()
    const draft = reader.getByRole("dialog", { name: "Add comment" })
    await expect(draft.locator(".note-excerpt")).toContainText("Daniel · Is anyone still out there?")
    await expect(draft.locator(".note-actor")).toContainText("@sam")
    await expect(button(draft, "Suggest an edit")).toHaveCount(0)
    await draft.getByLabel("Comment", { exact: true }).fill("Does Daniel know who is listening?")
    await button(draft, "Add comment").click()
    await expect(panel.locator(".note-message")).toContainText("Does Daniel know")
    await expect(button(panel, "Resolve")).toHaveCount(0)
    await button(page, "Salt Line").click()
    await button(page, "Comments").click()
    const editing = page.locator(".review-panel")
    await editing.locator(".note-card").filter({ hasText: "Does Daniel know" }).click()
    await editing.getByRole("textbox", { name: "Reply", exact: true }).fill("No. The voice surprises him.")
    await button(editing, "Reply").click()
    await expect(editing.locator(".note-message")).toHaveCount(2)
    if (process.env.PLOTEMA_PAGE_SHOTS)
      await page.screenshot({
        path: process.env.PLOTEMA_PAGE_SHOTS + "/paged-discussion.png",
        animations: "disabled",
      })
    await button(editing, "Resolve").click()
    await expect(button(editing, "Reopen")).toBeVisible()
    await button(panel, "Refresh comments").click()
    await expect(panel.locator(".note-event")).toContainText("@kit · Resolved")
    await expect(button(panel, "Reopen")).toHaveCount(0)
    await button(reader, "Read script").click()
    await button(reader, "Take the ferry").click()
    await expect(reader.locator(".pg-tools")).toContainText("On deck")
    await button(reader, "Comments").click()
    await expect(panel.locator(".note-card")).toHaveCount(0)
    await button(panel, "Comment on scene").click()
    await expect(draft.locator(".note-excerpt")).toContainText("On deck")
    await draft.getByLabel("Comment", { exact: true }).fill("How much time has passed?")
    await button(draft, "Add comment").click()
    await expect(panel.locator(".note-message")).toContainText("How much time")
    const reviews = await api(page, "reviewList", { id: "salt" })
    expect(reviews.revision).toBe(1)
    expect(reviews.threads.map((t: { anchor: { position: number } }) => t.anchor.position)).toEqual([1, 0])
  } finally {
    await reader.close()
  }
})

test("find a reply across scenes, open its thread and return to the same search on a narrow screen", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  const notes = [
    ["quay", "radio", "Does Daniel recognize the voice?"],
    ["deck", "deck", "Keep the crossing off camera."],
    ["quay", "start", "Can we see the lighthouse from the harbour?"],
  ]
  const requests: { action: string; payload: Record<string, unknown> }[] = []
  for (const [sceneId, targetId, body] of notes) {
    await api(page, "reviewCreate", {
      id: "salt",
      body,
      author: "Kit",
      requestId: crypto.randomUUID(),
      priority: sceneId === "deck" ? "high" : "normal",
      anchor: {
        revision: 1,
        sceneId,
        targetId,
        position: sceneId === "deck" ? 1 : 0,
        kind: sceneId === targetId ? "scene" : "block",
      },
    })
  }
  await api(page, "reviewReply", {
    id: "salt",
    threadId: 2,
    author: "Kit",
    requestId: crypto.randomUUID(),
    body: "Wait until the fog clears.",
  })
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call")) requests.push(r.postDataJSON())
  })
  await button(page, "Salt Line").click()
  await expect(page.locator(".pg-tools")).toContainText("A borrowed signal")
  await page.getByRole("tab", { name: "Comments" }).click()
  const rows = page.locator(".pg-threads").getByRole("option")
  await expect(rows).toHaveCount(3)
  await expect(rows.first()).toContainText("On deck")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/threads.png", animations: "disabled" })
  await button(page, "Status").click()
  await page.getByRole("menuitem", { name: "High priority" }).click()
  await expect(rows).toHaveCount(1)
  await page.setViewportSize({ width: 390, height: 844 })
  await button(page, "Scenes").click()
  const field = page.getByRole("searchbox", { name: "Search comments or authors" })
  await field.fill("FOG")
  await expect(rows.first()).toContainText("Wait until the fog clears.")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/narrow-threads.png",
      animations: "disabled",
    })
  // A peer can move the scene after the overview was rendered.
  await api(page, "placeScriptScene", {
    id: "salt", revision: 1, anchorId: "quay", before: true, change: { move: "deck" },
  })
  await rows.first().press("Enter")
  const panel = page.locator(".review-panel")
  await expect(panel.locator(".note-message")).toHaveCount(2)
  await expect(panel).toContainText("Keep the crossing off camera.")
  await expect(panel).toContainText("On deck")
  await button(page, "Read script").click()
  await expect(field).toHaveValue("FOG")
  await expect(rows).toHaveCount(1)
  await button(page, "Scenes").click()
  await expect(page.locator(".pg-tools")).toContainText("On deck")
  expect(requests.filter((r) => ["get", "openProject"].includes(r.action))).toEqual([])
  const reviews = requests.filter((r) => r.action === "reviewList")
  expect(reviews.some((r) => r.payload.sceneId === "deck")).toBe(true)
  expect(reviews.every((r) => r.payload.overview || r.payload.sceneId)).toBe(true)
})

test.describe("workspace-wide reviewer", () => {
  test.use({ managed: false })
  test("quote a few words in a paged paragraph with the keyboard shortcut", async ({ page, signIn }) => {
    await signIn(page, "reviewer")
    await expect(page.locator(".read-chapter")).toContainText("Is anyone still out there?")
    await expect(button(page, "Edit scene")).toHaveCount(0)
    await button(page, "Comments").click()
    await page.locator(".reviewer-page").focus()
    await page.locator('[data-review-text="radio"]').evaluate((el) => {
      const range = document.createRange()
      range.setStart(el.firstChild!, 3)
      range.setEnd(el.firstChild!, 9)
      window.getSelection()!.removeAllRanges()
      window.getSelection()!.addRange(range)
    })
    await page.keyboard.press("Control+Alt+m")
    const draft = page.getByRole("dialog", { name: "Add comment" })
    await expect(draft).toBeVisible()
    await draft.getByLabel("Comment", { exact: true }).fill("Who is he expecting?")
    await button(draft, "Add comment").click()
    await expect(page.locator(".note-message")).toContainText("Who is he expecting?")
    await expect(page.locator('[data-review-text="radio"] mark')).toHaveText("anyone")
    await expect(button(page, "Resolve")).toHaveCount(0)
  })
})

async function grant(page: Page, actor: "reviewer" | "editor", enabled = true) {
  const { version } = await api(page, "projectAccess", { id: "salt" })
  await api(page, "updateProjectAccess", {
    id: "salt",
    owner: users.admin.username,
    version,
    members: enabled ? [{ username: users[actor].username, access: actor }] : [],
  })
}

test("a paged review keeps the unsent comment when the quote changes and access is later revoked", async ({
  page,
  browser,
  signIn,
}) => {
  await signIn(page, "admin")
  await grant(page, "reviewer")
  const reader = await browser.newPage()
  try {
    await signIn(reader, "reviewer")
    await button(reader, "Salt Line").click()
    await button(reader, "Comments").click()
    await button(reader, "Comment on line 2").click()
    const draft = reader.getByRole("dialog", { name: "Add comment" })
    const text = draft.getByLabel("Comment", { exact: true })
    const mine = "Was this meant as a question?"
    await text.fill(mine)
    await api(page, "saveParagraph", {
      ...location,
      revision: 1,
      lineId: "radio",
      text: "Stay on this channel.",
    })
    const submit = button(draft, "Add comment")
    if (await submit.isEnabled()) await submit.click()
    await button(draft, "Refresh script").click()
    await expect(text).toHaveValue(mine)
    await expect(draft).toContainText("Stay on this channel.")
    await expect(submit).toBeDisabled()
    await button(draft, "Reattach").click()
    await expect(submit).toBeEnabled()
    await grant(page, "reviewer", false)
    await reader.bringToFront()
    const keep = button(reader, "Download unsent comments")
    await expect(keep).toBeVisible()
    const download = reader.waitForEvent("download")
    await keep.click()
    expect(await readFile(await (await download).path(), "utf8")).toBe("Comment\n" + mine)
    await expect(button(reader, "Salt Line")).toHaveCount(0)
    await expect(reader.locator(".reviewer-page")).toHaveCount(0)
    expect((await api(page, "reviewList", { id: "salt" })).threads).toHaveLength(0)
  } finally {
    await reader.close()
  }
})

for (const whole of [true, false]) {
  test(
    "revocation preserves unsent text from the " + (whole ? "scene editor" : "paragraph editor"),
    async ({ page, browser, signIn }) => {
      await signIn(page, "admin")
      await grant(page, "editor")
      const writerPage = await browser.newPage()
      try {
        await signIn(writerPage, "editor")
        await button(writerPage, "Salt Line").click()
        const mine = "The captain will hear you."
        if (whole) {
          await button(writerPage, "Edit scene").click()
          await writer(writerPage).getByLabel("Dialogue 2", { exact: true }).fill(mine)
        } else {
          await button(writerPage.locator(".read-chapter"), "Edit paragraph · 2").click()
          await writerPage
            .getByRole("dialog", { name: "Edit paragraph", exact: true })
            .getByRole("textbox")
            .fill(mine)
        }
        await grant(page, "editor", false)
        await writerPage.bringToFront()
        // Wake the library membership check without waiting for its 30 s poll.
        await writerPage.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
        const keep = button(writerPage, "Download draft")
        await expect(keep).toBeVisible()
        const download = writerPage.waitForEvent("download")
        await keep.click()
        const local = await readFile(await (await download).path(), "utf8")
        const patch = JSON.parse(local)
        expect(patch).toMatchObject({ ...location, revision: 1 })
        expect(patch.changes).toEqual([{ id: "radio", text: mine, ...(whole ? { line: 2 } : {}) }])
        expect(local).not.toMatch(/Daniel|Is anyone|static|harbour|recorded|translations|camera/)
        await expect(button(writerPage, "Salt Line")).toHaveCount(0)
        await expect(writerPage.locator(".read-chapter")).toHaveCount(0)
        expect((await read(page, 1)).scene.blocks[1].text).toBe("Is anyone still out there?")
      } finally {
        await writerPage.close()
      }
    },
  )
}

const rejected = {
  status: 503,
  headers: { "Retry-After": "1", "Plotema-Admission": "rejected" },
  json: { code: "storage", message: "Workspace busy. Retry shortly" },
}

test("retry only a refused admission and keep typing separate from the pending scene save", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  const bodies: string[] = []
  await page.route("**/api/call", async (route) => {
    const request = route.request()
    if (request.postDataJSON().action !== "saveScriptScene") return route.continue()
    bodies.push(request.postData()!)
    if (bodies.length === 1) return route.fulfill(rejected)
    return route.continue()
  })
  const line = dialog.getByLabel("Dialogue 2", { exact: true })
  await line.fill("First transmission.")
  await button(dialog, "Save").click()
  await expect.poll(() => bodies.length).toBeGreaterThan(0)
  await line.fill("Second transmission.")
  await expect(dialog.getByText("Revision 2", { exact: true })).toBeVisible()
  expect(bodies).toHaveLength(2)
  expect(bodies[1]).toBe(bodies[0])
  await expect(line).toHaveValue("Second transmission.")
  expect((await read(page, 2)).scene.blocks[1].text).toBe("First transmission.")
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 3", { exact: true })).toBeVisible()
  expect((await read(page, 3)).scene.blocks[1].text).toBe("Second transmission.")
  expect(bodies).toHaveLength(3)
})

test("stop after one queue retry and never repeat a paragraph save on an ambiguous 503", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await button(page, "Salt Line").click()
  await button(page.locator(".read-chapter"), "Edit paragraph · 2").click()
  const dialog = page.getByRole("dialog", { name: "Edit paragraph", exact: true })
  const line = dialog.getByRole("textbox")
  const bodies: string[] = []
  await page.route("**/api/call", async (route) => {
    const request = route.request()
    if (request.postDataJSON().action !== "saveParagraph") return route.continue()
    bodies.push(request.postData()!)
    if (bodies.length <= 2) return route.fulfill(rejected)
    // The proxy reports an error after the upstream write succeeded.
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    await route.fulfill({ ...rejected, headers: { "Retry-After": "1" } })
  })
  await line.fill("A change in the wind.")
  const submit = button(dialog, "Save changes")
  await submit.click()
  await expect(dialog.getByRole("alert")).toBeVisible()
  expect(bodies).toHaveLength(2)
  expect(bodies[1]).toBe(bodies[0])
  expect((await read(page, 1)).scene.blocks[1].text).toBe("Is anyone still out there?")
  await line.fill("Hold your fire.")
  await submit.click()
  await expect.poll(() => bodies.length).toBeGreaterThanOrEqual(3)
  await expect(submit).toBeEnabled()
  await expect(dialog.getByRole("alert")).toBeVisible()
  expect(bodies).toHaveLength(3)
  await expect(line).toHaveValue("Hold your fire.")
  expect((await read(page, 2)).scene.blocks[1].text).toBe("Hold your fire.")
})

test("fit long translated tabs and keep the search icon out of the input at narrow widths", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await page.evaluate(() =>
    localStorage.setItem("preferences", JSON.stringify({ language: "fr", theme: "light" })),
  )
  await page.setViewportSize({ width: 960, height: 640 })
  await page.reload()
  await button(page, "Salt Line").click()
  const tab = page.getByRole("tab", { name: "Commentaires" })
  await tab.click()
  await page.evaluate(() => document.fonts.ready)
  for (const width of [960, 320]) {
    if (width === 320) {
      await page.setViewportSize({ width, height: 680 })
      await page.locator(".pg-toggle").click()
    }
    await expect(tab).toBeVisible()
    const box = await page.locator(".pg-body aside").evaluate((el) => {
      const icon = el.querySelector(".search-field__group svg")!.getBoundingClientRect()
      const input = el.querySelector(".search-field__group input")!.getBoundingClientRect()
      const tabs = [...el.querySelectorAll('[role="tab"],[role="tablist"]')]
      return {
        width: icon.width,
        gap: input.left - icon.right,
        clipped: tabs.filter((t) => t.scrollWidth > t.clientWidth + 1).length,
      }
    })
    expect(box.width).toBeGreaterThanOrEqual(12)
    expect(box.gap).toBeGreaterThanOrEqual(-1)
    expect(box.clipped).toBe(0)
  }
})

async function arrange(page: Page, name: string) {
  await button(page, "Script order").click()
  await page.getByRole("menuitem", { name, exact: true }).click()
  return page.getByRole("dialog", { name, exact: true })
}

test("insert and move a scene while preserving its number, text and existing paths", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await button(page, "Salt Line").click()
  await expect(page.locator(".read-chapter")).toContainText("Daniel")
  const add = await arrange(page, "Insert scene")
  await add.getByLabel("Scene title", { exact: true }).fill("Low tide")
  await add.getByLabel("Scene heading", { exact: true }).fill("EXT. BAY - DAWN")
  const number = add.getByLabel("Scene number", { exact: true })
  await number.fill("1 A")
  await expect(add.getByRole("alert")).toContainText("Use 1–16 characters")
  await expect(button(add, "Insert")).toBeDisabled()
  await number.fill("1A")
  await expect(add.getByRole("alert")).toHaveCount(0)
  await expect(add.locator(".pg-sequence li")).toHaveText(["1A borrowed signal", "2Low tide1A"])
  await page.evaluate(() => document.fonts.ready)
  for (const width of [320, 960, 1440]) {
    await page.setViewportSize({ width, height: width === 320 ? 680 : 960 })
    const layout = await add.evaluate((dialog) => {
      const tabs = [...dialog.querySelectorAll('[role="tab"]')]
      return {
        overflow: dialog.scrollWidth - dialog.clientWidth,
        clipped: tabs.filter((tab) => {
          const range = document.createRange()
          range.selectNodeContents(tab.firstChild!)
          const text = range.getBoundingClientRect()
          const box = tab.getBoundingClientRect()
          return text.height > box.height || text.left < box.left || text.right > box.right
        }).length,
      }
    })
    expect(layout.overflow).toBeLessThanOrEqual(1)
    expect(layout.clipped).toBe(0)
  }
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/insert.png",
      animations: "disabled",
    })
  await button(add, "Insert").click()
  const editor = writer(page)
  await editor.getByLabel("Action 1", { exact: true }).fill("The tide is out.")
  await button(editor, "Save").click()
  await expect(editor.getByText("Revision 3", { exact: true })).toBeVisible()
  await button(editor, "Read script").click()
  await expect(page.locator(".read-chapter")).toContainText("The tide is out.")
  const duplicate = await arrange(page, "Insert scene")
  await duplicate.getByLabel("Scene title", { exact: true }).fill("Spring tide")
  await duplicate.getByLabel("Scene number", { exact: true }).fill("1a")
  await button(duplicate, "Insert").click()
  await expect(duplicate.getByRole("alert")).toContainText("Scene numbers must be unique")
  await expect(button(duplicate, "Insert")).toBeDisabled()
  await button(duplicate, "Cancel").click()
  const move = await arrange(page, "Move scene")
  await move.getByRole("searchbox").fill("harbour")
  const option = move.getByRole("option", { name: /A borrowed signal/ })
  await expect(option).toBeVisible()
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/move.png",
      animations: "disabled",
    })
  await option.click()
  await expect(move.locator(".pg-sequence li")).toHaveText(["1Low tide1A", "2A borrowed signal"])
  await move.getByRole("tab", { name: "After" }).click()
  await expect(button(move, "Move")).toBeDisabled()
  await move.getByRole("tab", { name: "Before" }).click()
  await button(move, "Move").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 4")
  await expect(page.locator(".read-chapter")).toContainText("The tide is out.")
  const current = await api(page, "scriptPage", { id: "salt" })
  expect(current.rows.map((r: { title: string }) => r.title)).toEqual([
    "Low tide",
    "A borrowed signal",
    "On deck",
  ])
  expect(current.rows[0].number).toBe("1A")
  await page.getByRole("option", { name: "A borrowed signal" }).click()
  await button(page, "Take the ferry").click()
  await expect(page.locator(".read-chapter")).toContainText("On deck")
})

test("a stale insertion keeps the typed title and requires a fresh preview", async ({ page, signIn }) => {
  await signIn(page, "admin")
  await button(page, "Salt Line").click()
  await expect(page.locator(".read-chapter")).toContainText("Daniel")
  const add = await arrange(page, "Insert scene")
  const title = add.getByLabel("Scene title", { exact: true })
  await title.fill("The fog lifts")
  await api(page, "placeScriptScene", {
    id: "salt",
    revision: 1,
    anchorId: "deck",
    before: false,
    change: { move: "quay" },
  })
  await button(add, "Insert").click()
  await expect(button(add, "Load latest")).toBeVisible()
  await expect(button(add, "Insert")).toBeDisabled()
  await button(add, "Load latest").click()
  await expect(title).toHaveValue("The fog lifts")
  await expect(add.locator(".pg-sequence li")).toHaveText(["2A borrowed signal", "3The fog lifts"])
  await button(add, "Insert").click()
  await expect(writer(page).getByText("Revision 3", { exact: true })).toBeVisible()
})

test("a draft follows its scene through a move and compares a second move with concurrent wording", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  const line = dialog.getByLabel("Dialogue 2", { exact: true })
  await line.fill("A signal?")
  const move = (revision: number, before: boolean) =>
    api(page, "placeScriptScene", {
      id: "salt",
      revision,
      anchorId: "deck",
      before,
      change: { move: "quay" },
    })
  await move(1, false)
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 3", { exact: true })).toBeVisible()
  await expect(dialog.locator(".sw-number")).toHaveText("2")
  await line.fill("A second signal?")
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 4", { exact: true })).toBeVisible()
  await line.fill("A third signal?")
  await move(4, true)
  await api(page, "saveParagraph", {
    ...location,
    revision: 5,
    lineId: "radio",
    text: "A ship?",
  })
  await button(dialog, "Save").click()
  const comparison = page.getByRole("dialog", {
    name: "Merge changes",
    exact: true,
  })
  await expect(comparison).toContainText("A ship?")
  await button(comparison, "Keep mine").click()
  await button(comparison, "Keep editing").click()
  await expect(dialog.locator(".sw-number")).toHaveText("1")
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 7", { exact: true })).toBeVisible()
  expect((await read(page, 7)).scene.blocks[1].text).toBe("A third signal?")
})
