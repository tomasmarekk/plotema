import type { StoryTest } from "../src/storyTests"
import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { makeBlock, makeChoice, makeProject, makeScene, type Project } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1490, height: 930 },
})

async function invoke<T = Project>(
  page: Page,
  action: string,
  payload: object,
  actor: "editor" | "successor" = "editor",
): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users[actor].username, action, payload },
  })
  expect(res.status(), action).toBe(200)
  return res.json()
}

function sample(count = 1) {
  const p = makeProject("The last crossing", "The lower pier")
  const [pier] = p.scenes
  pier.blocks = [makeBlock("action", "A foghorn sounds twice.")]
  pier.productionNumber = "014"
  pier.choices = [
    {
      ...makeChoice("bank", "Take the ferry", "paid", "!closed"),
      id: "cross",
      once: true,
      translations: { fr: { text: "Prendre le ferry", status: "final" } },
    },
    ...Array.from({ length: count }, (_, i) => ({
      ...makeChoice("bank", i ? "Route " + i : "Follow the lights"),
      id: "other" + i,
    })),
    { ...makeChoice("third", "Turn back"), id: "turn" },
  ]
  p.scenes.push(
    { ...makeScene("North bank"), id: "bank", productionNumber: "015" },
    { ...makeScene("The road inland"), id: "third", productionNumber: "016" },
  )
  p.characters = [{ id: "keeper", name: "Nora Dean", description: "", color: "#80aaff" }]
  p.storylines = [
    {
      id: "secret",
      title: "The crossing",
      summary: "",
      color: "#94adff",
      status: "draft",
      beats: [
        {
          id: "letter",
          title: "The sealed letter",
          description: "Nora reveals who sent the letter.",
          status: "draft",
        },
      ],
    },
  ]
  return p
}
async function route(page: Page, p: Project, name: string, choice: string) {
  return invoke<StoryTest>(page, "storyTestSave", {
    id: p.id,
    revision: p.revision,
    name,
    notes: "",
    route: { start: "", initial: [], initialValues: {}, path: [choice] },
  })
}
async function enter(page: Page, count = 1) {
  const p = await invoke(page, "save", { project: sample(count) })
  const test = await route(page, p, "Night ferry", "cross")
  await route(page, p, "Harbour lights", "other0")
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  return { p, test, head: () => invoke(page, "get", { id: p.id }) }
}
const modal = (page: Page) => page.getByRole("dialog", { name: "Insert scene on path", exact: true })
async function start(page: Page, edit = false) {
  if (edit) {
    await button(page, "Edit choice · Take the ferry").click()
    await button(page, "Insert scene on path").click()
  } else {
    await button(page, "More actions · Take the ferry").click()
    await page.getByRole("menuitem", { name: "Insert scene on path" }).click()
  }
  const form = modal(page)
  await expect(form.locator(".ip-impact")).toContainText("Night ferry")
  return form
}
test("insert a spoken beat, retain parallel routes and undo and redo in one edit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { p, head } = await enter(page)
  const form = await start(page)
  const create = button(form, "Insert scene")
  await expect(create).toBeDisabled()
  await expect(form.locator(".ip-impact")).toContainText("Final translations to review · 1")
  await expect(form.locator(".ip-impact")).not.toContainText("Harbour lights")
  const number = form.getByLabel("Scene number")
  await expect(number).toHaveValue("014A")
  await form.getByRole("combobox", { name: "Story beat" }).fill("sealed")
  await page.getByRole("option", { name: /The sealed letter/ }).click()
  await expect(form.getByLabel("Title", { exact: true })).toHaveValue("The sealed letter")
  await number.fill("015")
  await expect(create).toBeDisabled()
  await number.fill("014A")
  await form.getByRole("combobox", { name: "Speaker" }).fill("Nora")
  await page.getByRole("option", { name: "Nora Dean" }).click()
  await form.getByLabel("Opening paragraph").fill("He knew the river would rise.")
  await form.getByLabel("Scene heading").fill("INT. WHEELHOUSE – NIGHT")
  await expect(form.locator(".ip-route")).toContainText("North bank")
  expect(await head()).toEqual(p)
  await create.click()
  await expect(form).toHaveCount(0)
  const updated = await head()
  const [source, added, bank] = updated.scenes
  expect(source.choices[0]).toMatchObject({
    id: "cross",
    target: added.id,
    effect: "paid",
    once: true,
    translations: { fr: { status: "review" } },
  })
  expect(source.choices.slice(1)).toEqual(p.scenes[0].choices.slice(1))
  expect(added).toMatchObject({
    title: "The sealed letter",
    synopsis: "Nora reveals who sent the letter.",
    productionNumber: "014A",
    heading: "INT. WHEELHOUSE – NIGHT",
  })
  expect(added.blocks[0]).toMatchObject({
    speaker: "keeper",
    kind: "dialogue",
    text: "He knew the river would rise.",
  })
  expect(updated.storylines![0].beats[0].sceneId).toBe(added.id)
  expect(added.choices[0].target).toEqual(bank.id)
  await expect(page.locator("#b-" + added.blocks[0].id)).toBeVisible()
  await button(page, "Undo").click()
  await expect.poll(async () => (await head()).revision).toBe(3)
  expect((await head()).scenes).toEqual(p.scenes)
  expect((await head()).storylines).toEqual(p.storylines)
  await button(page, "Redo").click()
  await expect.poll(async () => (await head()).revision).toBe(4)
  expect((await head()).scenes).toEqual(updated.scenes)
})
test("reconnect the interrupted path only and play the proposed arrival before updating", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { p, test, head } = await enter(page)
  const form = await start(page, true)
  await form.getByLabel("Title", { exact: true }).fill("Between the piers")
  await button(form, "Insert scene").click()
  await expect(form).toHaveCount(0)
  const added = (await head()).scenes[1]
  await page.getByRole("tab", { name: "Story tests", exact: true }).click()
  await button(page, "Run all").click()
  await expect(page.locator(".qt-summary")).toContainText("Failed 1")
  await button(page, "Reconnect paths").click()
  const review = page.getByRole("dialog", { name: "Reconnect paths" })
  await expect(review.locator(".qr-visit[data-new=true]")).toContainText("Between the piers")
  await expect(review.locator(".qr-visit[data-new=true]")).toContainText("Take the ferry")
  await expect(review.locator(".qr-visit").last()).toContainText("North bank")
  await review.getByRole("checkbox", { name: "Select test · " + test.name }).press("Space")
  await button(review, "Play proposed path").click()
  await expect(page.locator(".player h1")).toHaveText("North bank")
  await button(page.locator(".player"), "Back to tests").click()
  await button(review, "Update paths · 1").click()
  await expect(review).toHaveCount(0)
  const list = await invoke<StoryTest[]>(page, "storyTestList", { id: p.id, revision: 2 })
  expect(list.find((r) => r.testId === test.testId)?.route.path).toEqual(["cross", added.choices[0].id])
  expect(list.find((r) => r.name === "Harbour lights")?.version).toBe(1)
})

test("select incoming choices across pages and preserve filters and the search input on small screens", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { p, head } = await enter(page, 24)
  const form = await start(page)
  await form.getByLabel("Title", { exact: true }).fill("Between two shores")
  await expect(form.locator(".ip-list .play-pages")).toContainText("1–5 / 24")
  await form.locator(".ip-list .play-pages button").last().click()
  await form.getByRole("checkbox", { name: /Route 8$/ }).press("Space")
  for (const width of [1120, 790, 780, 580, 390, 320]) {
    await page.setViewportSize({ width, height: 780 })
    await expect
      .poll(() =>
        form.evaluate((el) => {
          const b = (selector: string) => el.querySelector(selector)!.getBoundingClientRect()
          const a = b(".ip-filter .world-search"),
            i = b(".ip-filter input"),
            icon = b(".ip-filter svg"),
            submit = b(".ip-filter .button")
          return (
            el.scrollWidth - el.clientWidth < 2 &&
            a.left <= icon.left &&
            icon.right <= i.left + 0.5 &&
            i.width >= 106 &&
            (a.right <= submit.left || a.bottom <= submit.top)
          )
        }),
      )
      .toBe(true)
  }
  await form.locator(".ip-filter svg").first().click()
  const search = form.getByLabel("Find scene, choice or ID")
  await expect(search).toBeFocused()
  await page.keyboard.type("Route 1")
  await page.keyboard.press("Enter")
  await expect(form).toBeVisible()
  await expect(form.locator(".ip-list .play-pages")).toContainText("1–5 / 11")
  await button(form, "Select matches").click()
  await expect(form.locator(".ip-summary")).toContainText("13 / 25")
  await search.fill("")
  const subset = form.getByRole("checkbox", { name: /Show selected/ })
  await subset.press("Space")
  await expect(form.locator(".ip-list .play-pages")).toContainText("1–5 / 12")
  await subset.press("Space")
  await search.fill("lights")
  await form.getByRole("checkbox", { name: /Follow the lights/ }).press("Space")
  await expect(form).toContainText("Harbour lights")
  expect(await head()).toEqual(p)
  await button(form, "Insert scene").click()
  await expect(form).toHaveCount(0)
  const fresh = await head()
  const [source, added] = fresh.scenes
  expect(source.choices.filter((c) => c.target === added.id)).toHaveLength(14)
  expect(source.choices.find((c) => c.id === "other19")?.target).toEqual(added.id)
  expect(source.choices.find((c) => c.id === "other8")?.target).toEqual(added.id)
  expect(source.choices.find((c) => c.id === "other2")?.target).toEqual("bank")
  expect(source.choices.at(-1)).toEqual(p.scenes[0].choices.at(-1))
})

test("edit from the story map, protect a changed prompt and place the scene before its destination", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const data = sample()
  const bank = data.scenes.splice(1, 1)[0]
  data.scenes.push(bank)
  const p = await invoke(page, "save", { project: data })
  const head = () => invoke(page, "get", { id: p.id })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await page.getByRole("tab", { name: "Story map", exact: true }).first().click()
  const prompt = page.locator(".graph-choice").filter({ hasText: "Take the ferry" }).first()
  await prompt.click()
  const edit = page.getByRole("dialog", { name: "Edit choice", exact: true })
  const insert = button(edit, "Insert scene on path")
  await insert.click()
  const form = modal(page)
  await button(form, "Cancel").click()
  await expect(edit.getByLabel("Choice text")).toHaveValue("Take the ferry")
  await edit.getByLabel("Choice text").fill("Wait for the ferry")
  await expect(insert).toBeDisabled()
  await expect(edit).toContainText("Save your choice edits first.")
  await button(edit, "Cancel").click()
  expect(await head()).toEqual(p)
  await prompt.click()
  await insert.click()
  await form.getByLabel("Title", { exact: true }).fill("Inside the wheelhouse")
  await form.getByRole("button", { name: /Script order/ }).click()
  await page.getByRole("option", { name: /Before/ }).click()
  await button(form, "Insert scene").click()
  await expect(form).toHaveCount(0)
  const saved = await head()
  expect(saved.scenes.map((s) => s.title)).toEqual([
    "The lower pier",
    "The road inland",
    "Inside the wheelhouse",
    "North bank",
  ])
  expect(saved.scenes[0].choices[0].target).toEqual(saved.scenes[2].id)
  expect(saved.scenes[2].choices[0].target).toEqual("bank")
})

test("recheck a new test without losing the draft, then refuse a changed script", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { p, head } = await enter(page)
  const form = await start(page)
  await form.getByLabel("Title", { exact: true }).fill("West gate")
  await route(page, p, "Passing the gate", "cross")
  await button(form, "Insert scene").click()
  await expect(form.getByRole("alert")).toContainText("Refresh the preview")
  await button(form, "Recheck").click()
  await expect(form).toContainText("Passing the gate")
  await expect(form.getByLabel("Title", { exact: true })).toHaveValue("West gate")
  p.scenes[0].notes = "New direction"
  const saved = await invoke(page, "save", { project: p })
  await button(form, "Insert scene").click()
  await expect(form.getByRole("alert")).toContainText("Refresh the preview")
  await expect(button(form, "Insert scene")).toBeDisabled()
  await button(form, "Cancel").click()
  expect(await head()).toEqual(saved)
})
