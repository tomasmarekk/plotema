import { expect, type Locator, type Page } from "@playwright/test"
import { makeProject, type Asset, type Project } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 940 },
})

async function call<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const origin = new URL(page.url()).origin
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, username: users.editor.username, payload },
  })
  expect(res.status(), action).toBe(200)
  return res.json()
}

async function image(page: Page, id: string, color: string) {
  const base64 = await page.evaluate((fill) => {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = 16
    const brush = canvas.getContext("2d")!
    brush.fillStyle = fill
    brush.fillRect(0, 0, 16, 16)
    return canvas.toDataURL().split(",")[1]
  }, color)
  const data = await call<Pick<Asset, "hash" | "mime" | "bytes">>(page, "putAsset", {
    mime: "image/png",
    base64,
  })
  return { asset: { ...data, id, name: id + ".png", description: "" }, base64 }
}

const check = (root: Locator, name: string) => root.getByRole("checkbox", { name, exact: true })
async function select(root: Locator, name: string) {
  const option = check(root, name)
  await expect(option).not.toBeChecked()
  await option.press("Space")
}

async function open(page: Page, media = false) {
  const original = makeProject("Signal school", "Training day")
  original.characters = [
    {
      id: "ida",
      name: "Ida Bell",
      description: "An engineer on leave.",
      color: "#447bbb",
      profile: {
        voice: "Count the beats.",
        age: "36",
        actor: "Studio performer",
        notes: "Audition notes",
        fields: [
          { name: "Badge", value: "E-104" },
          { name: "Locker", value: "Platform 7" },
        ],
      },
    },
    { id: "robin", name: "Robin Orr", description: "The apprentice.", color: "#299f87" },
    { id: "guest", name: "Elsa Ward", description: "A passing stranger.", color: "#b277e4" },
  ]
  original.scenes[0].blocks = [
    { id: "school", kind: "dialogue", text: "One signal at a time.", speaker: "ida" },
  ]
  original.relationships = [
    {
      id: "lesson",
      from: "ida",
      to: "robin",
      label: "Mentor",
      description: "Teaching the night shift.",
      tone: "warm",
      turns: [
        { id: "fallout", sceneId: original.scenes[0].id, label: "Resigns", description: "A broken promise" },
      ],
    },
  ]
  const files = media
    ? [await image(page, "portrait", "#2879ae"), await image(page, "diagram", "#d4a654")]
    : []
  if (media) {
    original.assets = files.map((f) => f.asset)
    original.characters[0].profile!.portrait = "portrait"
    original.characters[0].profile!.assetIds = ["diagram"]
  }
  const source = await call(page, "save", { project: original })

  const project = makeProject("Night service", "On duty")
  project.characters = [
    {
      id: "ward",
      name: "Elsa Ward",
      description: "The station chief.",
      color: "#985569",
      profile: {
        age: "48",
        actor: "Returning performer",
        voice: "Never whisper.",
        notes: "Keep the local brief.",
        fields: [{ name: "Route", value: "South" }],
      },
    },
  ]
  project.scenes[0].blocks = [
    {
      id: "bell",
      speaker: "ward",
      kind: "dialogue",
      text: "Mind the bell.",
      meta: {
        voice: "recorded",
        status: "final",
        translations: { fr: { text: "La cloche.", status: "final" } },
      },
    },
  ]
  const before = await call(page, "save", { project })
  await button(page, "Refresh projects").click()
  await button(page, before.title).click()
  await expect(page.locator(".script-pane #b-bell")).toHaveValue("Mind the bell.")
  await page.keyboard.press("Control+g")
  await button(page.getByRole("dialog"), "Characters").click()
  await button(page, "Copy cast").click()
  const dialog = page.getByRole("dialog", { name: "Copy cast", exact: true })
  await button(dialog, source.title).click()
  await expect(check(dialog, "Ida Bell · ida")).toBeAttached()
  const read = () => call(page, "get", { id: before.id })
  const readSource = () => call(page, "get", { id: source.id })
  return { before, source, files, read, readSource, dialog }
}

async function review(dialog: Locator) {
  await button(dialog, "Review changes").click()
  const save = button(dialog, "Save to project")
  await expect(save).toBeEnabled()
  return save
}

async function apply(dialog: Locator) {
  await (await review(dialog)).click()
  await expect(dialog).toHaveCount(0)
}

test("copy selected profile fields and media, then undo and redo the entire revision", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { before, source, files, read, readSource, dialog } = await open(page, true)
  await select(dialog, "Ida Bell · ida")
  await expect(check(dialog, "Age")).toBeChecked()
  for (const field of ["Voice actor", "Private notes", "Locker"]) {
    await expect(check(dialog, field)).not.toBeChecked()
  }
  for (const field of ["Badge", "Portrait", "diagram.png"]) await select(dialog, field)
  const save = await review(dialog)
  expect(await read()).toEqual(before)
  await save.click()
  await expect(dialog).toHaveCount(0)
  const saved = await read()
  expect(saved.revision).toBe(before.revision + 1)
  expect(saved.characters).toHaveLength(2)
  const copy = saved.characters.find((c) => c.name === "Ida Bell")!
  expect(copy.id).not.toBe("ida")
  expect(copy).toMatchObject({
    description: "An engineer on leave.",
    profile: { age: "36", voice: "Count the beats.", fields: [{ name: "Badge", value: "E-104" }] },
  })
  expect(copy.profile?.actor).toBeFalsy()
  expect(copy.profile?.notes).toBeFalsy()
  expect(saved.assets).toHaveLength(2)
  for (const { asset, base64 } of files) {
    const localId = asset.id === "portrait" ? copy.profile?.portrait : copy.profile?.assetIds?.[0]
    const local = saved.assets!.find((a) => a.id === localId)!
    expect(local.hash).toEqual(asset.hash)
    expect(await call<{ mime: string; base64: string }>(page, "getAsset", { hash: local.hash })).toEqual({
      mime: "image/png",
      base64,
    })
  }
  expect(saved.scenes).toEqual(before.scenes)
  expect(saved.relationships ?? []).toEqual([])

  for (const [action, expected, revision] of [
    ["Undo", before, saved.revision + 1],
    ["Redo", saved, saved.revision + 2],
  ] as const) {
    await button(page, "Edit").click()
    await page.getByRole("menuitem", { name: action, exact: true }).click()
    await page.keyboard.press("Control+s")
    await expect.poll(async () => (await read()).revision).toBe(revision)
    const current = await read()
    expect(current).toEqual({ ...expected, revision, updatedAt: current.updatedAt })
  }
  expect(await readSource()).toEqual(source)
})

test("map to an existing role, opt into one update and connect a new co-star without copying scene turns", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { before, source, read, readSource, dialog } = await open(page)
  await select(dialog, "Ida Bell · ida")
  await button(dialog, "Use existing character").click()
  await button(dialog, "Elsa Ward · ward").click()
  await expect(check(dialog, "Age")).not.toBeChecked()
  await select(dialog, "Voice and delivery")
  await select(dialog, "Robin Orr · robin")
  await button(dialog, "Relationships").click()
  await select(dialog, "Mentor · lesson")
  await apply(dialog)
  const saved = await read()
  expect(saved.characters).toHaveLength(2)
  const local = before.characters[0]
  expect(saved.characters.find((c) => c.id === local.id)).toEqual({
    ...local,
    profile: { ...local.profile, voice: "Count the beats." },
  })
  const robin = saved.characters.find((c) => c.name === "Robin Orr")!
  expect(saved.relationships).toHaveLength(1)
  const [link] = saved.relationships!
  expect(link).toMatchObject({
    from: local.id,
    to: robin.id,
    label: "Mentor",
    tone: "warm",
    description: "Teaching the night shift.",
  })
  expect(link.turns ?? []).toEqual([])
  expect(saved.scenes).toEqual(before.scenes)
  expect(await readSource()).toEqual(source)
})

test("a narrow cast list requires a decision for a duplicate name before adding a separate role", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await page.setViewportSize({ width: 390, height: 780 })
  const { before, read, dialog } = await open(page)
  await select(dialog, "Elsa Ward · guest")
  await expect(dialog).toContainText("This name is already in use.")
  await expect(button(dialog, "Review changes")).toBeDisabled()
  await select(dialog, "Create a separate character with this name")
  await button(dialog, "Back to cast").click()
  await expect(check(dialog, "Elsa Ward · guest")).toBeChecked()
  await button(dialog, "Elsa Ward · guest").click()
  await expect(check(dialog, "Create a separate character with this name")).toBeChecked()
  await apply(dialog)
  const saved = await read()
  expect(saved.characters.map((c) => c.name)).toEqual(["Elsa Ward", "Elsa Ward"])
  expect(saved.characters.find((c) => c.id === "ward")).toEqual(before.characters[0])
  expect(saved.characters.find((c) => c.id !== "ward")?.description).toBe("A passing stranger.")
  expect(saved.scenes).toEqual(before.scenes)
})

for (const failure of ["source revision", "source access"] as const) {
  test(
    "recheck " + failure + " after preview and leave the destination untouched",
    async ({ page, signIn }) => {
      await signIn(page, "editor")
      const { source, before, dialog, read } = await open(page)
      await select(dialog, "Robin Orr · robin")
      const save = await review(dialog)
      if (failure === "source revision") {
        source.characters[1].description = "Now leading the night shift."
        await call(page, "save", { project: source })
      } else {
        const { version } = await call<{ version: number }>(page, "projectAccess", { id: source.id })
        await call<unknown>(page, "updateProjectAccess", {
          id: source.id,
          version,
          owner: users.successor.username,
          members: [{ username: users.editor.username, access: "reviewer" }],
        })
      }
      const [applied] = await Promise.all([
        page.waitForResponse(
          (response) =>
            response.url().endsWith("/api/call") &&
            response.request().postDataJSON().action === "castCopyApply",
        ),
        save.click(),
      ])
      expect(applied.status()).toBe(failure === "source revision" ? 409 : 403)
      await expect(dialog.getByRole("alert")).toBeVisible()
      expect(await read()).toEqual(before)
      expect(await call<unknown[]>(page, "history", { id: before.id })).toHaveLength(1)
    },
  )
}

test("bulk fields apply across search results and keep individual notes and files private", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { before, dialog, read } = await open(page, true)
  await button(dialog, "Select matches").click()
  await expect(button(dialog, "Review changes")).toBeDisabled()
  await dialog.getByRole("button", { name: /^Check names/ }).click()
  await expect(check(dialog, "Robin Orr · robin")).toHaveCount(0)
  await check(dialog, "Elsa Ward · guest").press("Space")
  await expect(button(dialog, "Review changes")).toBeEnabled()
  await button(dialog, "Ida Bell · ida").click()
  await check(dialog, "Description").press("Space")
  const search = dialog.locator(".cc-roster-top input")
  await search.fill("Robin")
  await expect(check(dialog, "Ida Bell · ida")).toHaveCount(0)
  await button(dialog, "Choose fields in bulk").click()
  await expect(check(dialog, "Description")).toBeChecked({ indeterminate: true })
  await check(dialog, "Description").press("Space")
  await expect(check(dialog, "Description")).toBeChecked()
  await expect(check(dialog, "Private notes")).toHaveCount(0)
  await expect(check(dialog, "Voice actor")).toHaveCount(0)
  await select(dialog, "Portrait")
  await expect(dialog.getByRole("status")).toContainText("128 MiB")
  await review(dialog)
  await button(dialog, "Back").click()
  await button(dialog, "Choose fields in bulk").click()
  await expect(check(dialog, "Portrait")).toBeChecked()
  await apply(dialog)
  const saved = await read()
  expect(saved.revision).toBe(before.revision + 1)
  expect(saved.characters).toHaveLength(3)
  expect(saved.assets).toHaveLength(1)
  expect(saved.characters[0]).toEqual(before.characters[0])
  expect(saved.characters[1].description).toBe("An engineer on leave.")
  expect(saved.characters[2].description).toBe("The apprentice.")
  expect(saved.characters[1].profile).toEqual({
    age: "36",
    voice: "Count the beats.",
    portrait: saved.assets![0].id,
  })
})

test("changing a counterpart clears its old relationship selection and dismissal protects work", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { before, dialog, read } = await open(page)
  await select(dialog, "Ida Bell · ida")
  await select(dialog, "Robin Orr · robin")
  await button(dialog, "Relationships").click()
  await select(dialog, "Mentor · lesson")
  await button(dialog, "Ida Bell · ida").click()
  await button(dialog, "Use existing character").click()
  await button(dialog, "Elsa Ward · ward").click()
  await button(dialog, "Relationships").click()
  await expect(check(dialog, "Mentor · lesson")).not.toBeChecked()
  await button(dialog, "Close").click()
  const prompt = page.getByRole("dialog", { name: "Discard your selections?", exact: true })
  await button(prompt, "Cancel").click()
  await expect(prompt).toHaveCount(0)
  await expect(check(dialog, "Robin Orr · robin")).toBeChecked()
  await page.keyboard.press("Escape")
  await button(prompt, "Discard").click()
  await expect(dialog).toHaveCount(0)
  expect(await read()).toEqual(before)
})
