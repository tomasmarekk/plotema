import type { StoryTest } from "../src/storyTests"
import { growCastProject } from "./castGrowth"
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

function replyProject(count = 1) {
  const p = sample(count)
  const bank = p.scenes[1]
  bank.heading = "EXT. NORTH BANK – NIGHT"
  bank.blocks = [
    {
      ...makeBlock("dialogue", "The bridge is closed.", "keeper"),
      id: "reply",
      meta: {
        voice: "recorded",
        status: "final",
        translations: { fr: { text: "Le pont est fermé.", status: "final" } },
      },
    },
    makeBlock("action", "A bell sounds across the water."),
    makeBlock("dialogue", "Did you bring the letter?", "keeper"),
    makeBlock("dialogue", "Keep your voice down.", "keeper"),
  ]
  bank.choices = [
    { ...makeChoice("bank", "Ask about the letter"), id: "ask", once: true },
    {
      ...makeChoice("third", "Head inland"),
      id: "leave",
      prior: { mode: "all", tests: [{ choice: "ask", taken: true }] },
    },
  ]
  bank.shots = [
    {
      id: "shot",
      title: "The boat",
      framing: "Wide",
      movement: "",
      lens: "",
      setup: "",
      minutes: 2,
      notes: "",
      castIds: ["keeper"],
      panels: [{ id: "frame", action: "", durationMs: 800, lineId: "reply" }],
    },
  ]
  p.elements = [{ id: "bell", name: "Bell", owner: "", category: "Props", notes: "", status: "planned" }]
  p.breakdown = [
    {
      id: "ring",
      anchor: { sceneId: "bank", blockId: bank.blocks[1].id, start: 2, quote: "bell" },
      elementId: "bell",
      quantity: 1,
      notes: "",
    },
  ]
  p.storylines![0].beats[0].sceneId = "bank"
  p.scenes[2].choices = [
    {
      ...makeChoice(p.scenes[0].id, "Return to the pier"),
      id: "return",
      prior: { mode: "all", tests: [{ choice: "ask", taken: true }] },
    },
  ]
  return p
}
async function shared(page: Page, count = 1) {
  const p = await invoke(page, "save", { project: replyProject(count) })
  await route(page, p, "Night ferry", "cross")
  await route(page, p, "By the harbour lights", "other0")
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  return { p, head: () => invoke(page, "get", { id: p.id }) }
}
const variant = (page: Page) => page.getByRole("dialog", { name: "Create reply variant", exact: true })
async function expandReply(page: Page) {
  await button(page, "Edit branch in place · Take the ferry").click()
  await button(page.locator(".reply-warning"), "Create reply variant").click()
  const form = variant(page)
  await expect(form.locator(".ip-impact")).toContainText("Night ferry")
  return form
}

test("separate a shared reply, revise across pages, replay each branch and undo the complete edit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { p, head } = await shared(page)
  const form = await expandReply(page)
  const create = button(form, "Create variant")
  await expect(create).toBeEnabled()
  await expect(form.locator(".rv-links").last()).toContainText("The sealed letter")
  await expect(form.locator(".rv-links").last()).toContainText("Return to the pier")
  await expect(form.locator(".rv-links").first()).toContainText("This variant")
  await expect(form.locator(".ip-impact")).not.toContainText("By the harbour lights")
  const other = form.locator(".ip-incoming").getByRole("checkbox", { name: /Follow the lights/ })
  await other.press("Space")
  await expect(form.getByRole("alert")).toContainText("Leave at least one path")
  await expect(create).toBeDisabled()
  await other.press("Space")
  const name = form.getByLabel("Title", { exact: true })
  await name.fill("The ferryman’s warning")
  const text = "Nobody said the crossing was safe."
  await form.getByLabel("01 · Nora Dean", { exact: true }).fill(text)
  const filter = form.locator(".rv-lines .world-search")
  await filter.locator("svg").first().click()
  await expect(filter.getByRole("textbox")).toBeFocused()
  await page.keyboard.type("closed")
  await expect(form.locator(".rv-line")).toHaveCount(1)
  await filter.getByRole("textbox").fill("")
  await button(form, "Reply text · 4–4").click()
  await form.getByLabel("04 · Nora Dean").fill("Speak softly.")
  const only = form.getByRole("checkbox", { name: /^Edited/ })
  await only.press("Space")
  await expect(form.locator(".rv-line")).toHaveCount(2)
  await button(form, "Restore · 04 · Nora Dean").click()
  await expect(form.locator(".rv-line")).toHaveCount(1)
  await only.press("Space")
  await form.getByRole("checkbox", { name: /Storyboard/ }).press("Space")
  await form.getByRole("checkbox", { name: /Breakdown/ }).press("Space")
  expect(await head()).toEqual(p)
  await create.click()
  await expect(form).toBeHidden()
  const next = await head()
  const [from, added, bank] = next.scenes
  expect(next.revision).toBe(2)
  expect(bank).toEqual(p.scenes[1])
  expect(added.title).toBe("The ferryman’s warning")
  expect(from.choices[0].target).toBe(added.id)
  expect(from.choices[1].target).toBe(bank.id)
  expect(added.blocks[0]).toMatchObject({
    text,
    meta: { voice: "pending", status: "draft", translations: { fr: { status: "draft" } } },
  })
  expect(added.blocks[3].text).toBe("Keep your voice down.")
  expect(added.shots![0].panels[0].lineId).toBe(added.blocks[0].id)
  expect(next.breakdown?.at(-1)?.anchor.blockId).toBe(added.blocks[1].id)
  const ask = added.choices[0].id
  const leave = added.choices[1].id
  const play = (path: string[]) =>
    invoke<{ sceneId: string; available: string[] }>(page, "play", { project: next, path })
  expect(await play(["cross"])).toMatchObject({ sceneId: added.id, available: [ask] })
  expect(await play(["cross", ask])).toMatchObject({ sceneId: added.id, available: [leave] })
  expect(await play(["other0"])).toMatchObject({ sceneId: "bank", available: ["ask"] })
  await expect(page.locator("#b-" + added.blocks[0].id)).toBeVisible()
  await button(page, "Undo").click()
  await expect.poll(async () => (await head()).revision).toBe(3)
  expect((await head()).scenes).toEqual(p.scenes)
  expect((await head()).breakdown).toEqual(p.breakdown)
  await button(page, "Redo").click()
  await expect.poll(async () => (await head()).revision).toBe(4)
  expect((await head()).scenes).toEqual(next.scenes)
  expect((await head()).breakdown).toEqual(next.breakdown)
})

test("review additional arrivals on a narrow screen and preserve edits on a test refresh", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { p, head } = await shared(page, 9)
  await button(page, "More actions · Take the ferry").click()
  await page.getByRole("menuitem", { name: "Create reply variant" }).click()
  const form = variant(page)
  await expect(form.locator(".ip-impact")).toContainText("Night ferry")
  await form.getByLabel("01 · Nora Dean", { exact: true }).fill("This way.")
  for (const width of [1400, 845, 781, 770, 620, 390, 320]) {
    await page.setViewportSize({ width, height: 820 })
    await expect
      .poll(() =>
        form.evaluate((el) => {
          const fits = [
            el,
            ...el.querySelectorAll(
              ".ip-desk,.ip-form,.ip-check,.rv-heading,.rv-link,.world-search,.ip-filter,.modal__footer",
            ),
          ].every((e) => e.scrollWidth <= e.clientWidth + 1)
          const searches = Array.from(el.querySelectorAll(".world-search")).every((area) => {
            const icon = area.querySelector("svg")!.getBoundingClientRect(),
              i = area.querySelector("input")!.getBoundingClientRect()
            return (
              icon.width >= 13 &&
              icon.right <= i.left &&
              i.width >= 100 &&
              i.right <= area.getBoundingClientRect().right + 1
            )
          })
          const pages = Array.from(el.querySelectorAll(".play-pages")).every((pg) => {
            const a = pg.querySelector(".pagination__summary")!.getBoundingClientRect()
            const b = pg.querySelector(".pagination__content")!.getBoundingClientRect()
            return a.right <= b.left && Math.abs(a.top + a.height / 2 - b.top - b.height / 2) < 1
          })
          return fits && searches && pages
        }),
      )
      .toBe(true)
  }
  const filter = form.locator(".ip-incoming .world-search input")
  await filter.fill("Route 8")
  await form.getByRole("checkbox", { name: /Route 8/ }).press("Space")
  await route(page, p, "New crossing", "other8")
  const create = button(form, "Create variant")
  await create.click()
  await expect(form.getByRole("alert")).toContainText("Refresh the preview")
  await button(form, "Recheck").click()
  await expect(form.locator(".ip-impact")).toContainText("New crossing")
  await expect(form.getByRole("textbox", { name: "01 · Nora Dean", exact: true })).toHaveValue("This way.")
  await expect(form.getByRole("checkbox", { name: /Route 8/ })).toBeChecked()
  await create.click()
  await expect(form).toBeHidden()
  const next = await head()
  expect(next.scenes[0].choices[9].target).toBe(next.scenes[1].id)
  expect(next.scenes[0].choices[1].target).toBe("bank")
  expect(next.scenes[1].shots).toBeUndefined()
  expect(next.breakdown).toEqual(p.breakdown)
})

test("a map variant opens from an unchanged choice, cancel preserves the original and hides the action on single destinations", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await invoke(page, "save", { project: sample() })
  const head = () => invoke(page, "get", { id: p.id })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await button(page, "Edit choice · Turn back").click()
  const edit = page.getByRole("dialog", { name: "Edit choice", exact: true })
  await expect(button(edit, "Create reply variant")).toHaveCount(0)
  await button(edit, "Cancel").click()
  await page.getByRole("tab", { name: "Story map", exact: true }).first().click()
  await page.locator(".graph-choice").filter({ hasText: "Take the ferry" }).first().click()
  await button(edit, "Create reply variant").click()
  const form = variant(page)
  await expect(button(form, "Create variant")).toBeEnabled()
  await form.getByLabel("Title", { exact: true }).fill("Discard this variant")
  await button(form, "Cancel").click()
  await edit.getByLabel("Choice text").fill("Take a boat")
  await expect(button(edit, "Create reply variant")).toBeDisabled()
  await button(edit, "Cancel").click()
  expect(await head()).toEqual(p)
})

const comparison = (page: Page) => page.getByRole("dialog", { name: "Compare tests", exact: true })
const choiceForm = (page: Page) => page.getByRole("dialog", { name: "Edit choice", exact: true })

test("compare the saved script and an edited rule, replay either visit with overrides and return to the draft", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { p, head } = await shared(page)
  const ref = { id: p.id, revision: p.revision }
  await invoke(page, "storyTestSave", {
    ...ref,
    name: "Pass holder",
    notes: "Confirmed booking",
    route: { start: "", initial: ["pass"], initialValues: {}, path: ["cross", "ask", "leave"] },
  })
  const list = () => invoke<StoryTest[]>(page, "storyTestList", ref)
  const suite = await list()
  await button(page.locator(".branch-list"), "Edit choice · Take the ferry").click()
  const edit = choiceForm(page)
  await edit.getByLabel("Requires", { exact: true }).fill("pass")
  await button(edit, "Compare tests").click()
  const form = comparison(page)
  await expect(button(form, "2 New failures")).toBeVisible()
  await expect(button(form, "1 Still passing")).toBeVisible()
  const getCase = (name: string) => form.locator(".ix-case").filter({ hasText: name })
  await getCase("By the harbour lights").click()
  await expect(form.locator(".ix-diff").last()).toContainText("Available choices changed")
  await getCase("Night ferry").click()
  await expect(form.locator(".ix-diff").last()).toContainText("Choice locked")
  const player = form.locator(".player")
  const visit = form.getByRole("button", { name: /^Draft · Step 0/ })
  await visit.click()
  await expect(player.locator("h1")).toHaveText("The lower pier")
  await expect(button(player, "Take the ferry")).toHaveCount(0)
  await expect(button(player, "Save as test")).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(visit).toBeFocused()
  await form.getByRole("button", { name: /^Original · Step 0/ }).click()
  await button(player, "Take the ferry").click()
  await expect(player.locator("h1")).toHaveText("North bank")
  await button(player, "Back to comparison").click()
  await button(form, "1 Still passing").click()
  await form.locator(".world-search svg").first().click()
  const filter = form.getByRole("textbox", { name: "Search tests" })
  await expect(filter).toBeFocused()
  await filter.fill("booking")
  await expect(form.locator(".ix-caption")).toContainText("Overrides · pass")
  await form.getByRole("button", { name: /^Draft · Step 1/ }).click()
  await button(player, "Ask about the letter").click()
  await button(player, "Head inland").click()
  await expect(player.locator("h1")).toHaveText("The road inland")
  await button(player, "Back to comparison").click()
  await expect(filter).toHaveValue("booking")
  await expect(getCase("Pass holder")).toHaveAttribute("aria-pressed", "true")
  await button(form, "Back").click()
  await expect(edit.getByLabel("Requires", { exact: true })).toHaveValue("pass")
  await button(edit, "Test removal").click()
  const removal = page.getByRole("dialog", { name: "Test removal", exact: true })
  await expect(button(removal, "3 New failures")).toBeVisible()
  await expect(removal.locator(".ix-diff").last()).toContainText("Take the ferry")
  await button(removal, "Back").click()
  await button(edit, "Cancel").click()
  expect(await head()).toEqual(p)
  expect(await list()).toEqual(suite)
})

test("a new arrival can be played before inserting it, including an independent reply", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { p, head } = await shared(page)
  const insert = await start(page)
  await insert.getByLabel("Title", { exact: true }).fill("Wheelhouse")
  const form = comparison(page)
  await button(insert, "Compare tests").click()
  await expect(button(form, "1 New failures")).toBeVisible()
  await expect(form.locator(".ix-diff").last()).toContainText("Wheelhouse")
  await form.getByRole("button", { name: /^Draft · Step 1/ }).click()
  await expect(form.locator(".player h1")).toHaveText("Wheelhouse")
  await button(form.locator(".player"), "Continue").click()
  await expect(form.locator(".player h1")).toHaveText("North bank")
  await button(form, "Back to comparison").click()
  await button(form, "Back").click()
  await button(insert, "Cancel").click()
  const reply = await expandReply(page)
  await reply.getByLabel("Title", { exact: true }).fill("Across the bay")
  await reply.getByLabel("01 · Nora Dean", { exact: true }).fill("We made it through.")
  await button(reply, "Compare tests").click()
  await expect(form.locator(".ix-diff").last()).toContainText("Across the bay")
  await form.getByRole("button", { name: /^Draft · Step 1/ }).click()
  await expect(form.locator(".player")).toContainText("We made it through.")
  await button(form.locator(".player"), "Ask about the letter").click()
  await button(form.locator(".player"), "Head inland").click()
  await expect(form.locator(".player h1")).toHaveText("The road inland")
  await button(form, "Back to comparison").click()
  await button(form, "Back").click()
  await expect(reply.getByRole("textbox", { name: "01 · Nora Dean", exact: true })).toHaveValue(
    "We made it through.",
  )
  expect(await head()).toEqual(p)
  await button(reply, "Create variant").click()
  await expect(reply).toHaveCount(0)
  expect((await head()).revision).toBe(2)
})

test("refresh the suite in a narrow choice editor and separate fixes from outstanding failures", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p = await invoke(page, "save", { project: sample() })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await button(page.locator(".branch-list"), "Edit choice · Take the ferry").click()
  const edit = choiceForm(page)
  await button(edit, "Compare tests").click()
  const form = comparison(page)
  await expect(form).toContainText("No saved tests")
  for (let i = 0; i < 7; i++) await route(page, p, "Crossing " + i, "cross")
  await route(page, p, "Harbour", "other0")
  await button(form, "Refresh tests").click()
  await expect(button(form, "8 Still passing")).toBeVisible()
  await button(form, "Back").click()
  await edit.getByLabel("Requires", { exact: true }).fill("pass")
  await button(edit, "Save").click()
  const head = () => invoke(page, "get", { id: p.id })
  await expect.poll(async () => (await head()).revision).toBe(2)
  await button(page.locator(".branch-list"), "Edit choice · Take the ferry").click()
  await edit.getByLabel("Requires", { exact: true }).fill("!closed")
  await button(edit, "Compare tests").click()
  await expect(button(form, "8 Fixed")).toBeVisible()
  await page.setViewportSize({ width: 320, height: 740 })
  await button(form, "8 Fixed").click()
  await form.locator(".ix-list .play-pages button").last().click()
  await expect(form.locator(".ix-caption")).toContainText("Crossing 1")
  expect(
    await form.evaluate((el) =>
      [
        el,
        ...el.querySelectorAll(
          ".modal__body,.ix-desk,.ix-reading,.ix-case,.ix-step,.ix-list,.ix-visit,.world-search",
        ),
      ].every((e) => e.scrollWidth <= e.clientWidth + 1),
    ),
  ).toBe(true)
  await button(form, "Back").click()
  await edit.getByLabel("Requires", { exact: true }).fill("permit")
  await button(edit, "Compare tests").click()
  await expect(button(form, "8 Still failing")).toBeVisible()
  await expect(form.locator(".ix-reading[data-passed=false]")).toHaveCount(2)
  await button(form, "Back").click()
  await button(edit, "Cancel").click()
  expect((await head()).revision).toBe(2)
})

test("seek to an exact return in a loop and preserve a variant draft when an editor updates tests", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const p0 = replyProject(1)
  p0.scenes[1].choices.push({ ...makeChoice("bank", "Wait another minute"), id: "wait" })
  const p = await invoke(page, "save", { project: p0 })
  await invoke(page, "storyTestSave", {
    id: p.id,
    revision: p.revision,
    name: "Night ferry",
    notes: "",
    route: {
      start: "",
      initial: [],
      initialValues: {},
      path: ["cross", ...Array(18).fill("wait"), "ask", "leave"],
    },
  })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  const reply = await expandReply(page)
  await reply.getByLabel("Title", { exact: true }).fill("Wait for daylight")
  await button(reply, "Compare tests").click()
  const form = comparison(page)
  await expect(form.locator(".ix-step[aria-current] .ix-decision span")).toHaveText("1")
  await page.setViewportSize({ width: 390, height: 820 })
  const number = form.locator(".ix-path-controls input:visible")
  await number.fill("19")
  await number.press("Enter")
  await expect(form.locator(".ix-step[aria-current] .ix-decision span")).toHaveText("19")
  await form.getByRole("button", { name: /^Original · Step 19 / }).click()
  await expect(form.locator(".player h1")).toHaveText("North bank")
  await expect(button(form.locator(".player"), "Ask about the letter")).toBeVisible()
  await button(form, "Back to comparison").click()
  await expect(number).toHaveValue("19")
  await route(page, p, "Late ferry", "cross")
  await button(form, "Refresh tests").click()
  await expect(form).toHaveCount(0)
  await expect(reply.getByRole("alert")).toContainText("Refresh the preview")
  await expect(button(reply, "Create variant")).toBeDisabled()
  await button(reply, "Recheck").click()
  await expect(reply.locator(".ip-impact")).toContainText("Late ferry")
  await expect(reply.getByLabel("Title", { exact: true })).toHaveValue("Wait for daylight")
  await button(reply, "Compare tests").click()
  await expect(button(form, "2 New failures")).toBeVisible()
  expect(await invoke(page, "get", { id: p.id })).toEqual(p)
})

test("a new menu entry affects existing routes and refresh rejects a newer project revision", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { p, head } = await shared(page)
  await button(page, "Add choice").first().click()
  const edit = page.getByRole("dialog", { name: "Add choice", exact: true })
  await edit.getByLabel("Choice text").fill("Wait at the quay")
  await button(edit, "+ New scene").click()
  await edit.getByLabel("Title", { exact: true }).fill("Before sunrise")
  await button(edit, "Compare tests").click()
  const report = comparison(page)
  await expect(button(report, "2 New failures")).toBeVisible()
  await expect(report.locator(".ix-diff").last()).toContainText("Wait at the quay")
  await report.getByRole("button", { name: /^Draft · Step 0/ }).click()
  await button(report.locator(".player"), "Wait at the quay").click()
  await expect(report.locator(".player h1")).toHaveText("Before sunrise")
  await button(report, "Back to comparison").click()
  const after = await invoke(page, "save", { project: { ...p, title: "River crossing" } })
  await button(report, "Refresh tests").click()
  await expect(report.getByRole("alert")).toContainText("A newer revision exists")
  await expect(report.locator(".ix-visit")).toHaveCount(0)
  await button(report, "Back").click()
  await expect(edit.getByLabel("Title", { exact: true })).toHaveValue("Before sunrise")
  await button(edit, "Cancel").click()
  expect(await head()).toEqual(after)
})

test("build scenes across storylines, inspect test impact, save once and undo", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const source = sample()
  source.storylines!.push({
    id: "loss",
    title: "Nora's promise",
    color: "#e6b278",
    summary: "",
    status: "draft",
    beats: [
      {
        id: "second",
        title: "The promise",
        description: "Nora promised never to cross the river.",
        status: "review",
      },
      {
        id: "old",
        title: "Old road",
        description: "Already in the script.",
        status: "draft",
        sceneId: "third",
      },
    ],
  })
  const p = await invoke(page, "save", { project: source })
  const head = () => invoke(page, "get", { id: p.id })
  await route(page, p, "Night ferry", "cross")
  await route(page, p, "Harbour lights", "other0")
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  await page.getByRole("tab", { name: "Storylines", exact: true }).click()
  await button(page, "Build scenes").click()
  const dialog = page.getByRole("dialog", { name: "Build scenes", exact: true })
  await button(dialog, "Add · The sealed letter").click()
  const storyline = dialog.getByRole("combobox", { name: "Storyline", exact: true })
  await storyline.click()
  await storyline.pressSequentially("promise")
  await expect(storyline).toHaveValue("promise")
  await page.getByRole("option", { name: "Nora's promise", exact: true }).click()
  await expect(button(dialog, "Add · Old road")).toHaveCount(0)
  await button(dialog, "Add · The promise").click()
  await dialog.getByLabel("Scene heading").fill("INT. WHEELHOUSE - NIGHT")
  await button(dialog, "Join previous scene").click()
  await expect(dialog.locator(".bs-fields .bs-tag")).toHaveCount(2)
  await button(dialog, "Move into a separate scene · The promise").click()
  await expect(dialog.getByLabel("Scene heading")).toHaveValue("INT. WHEELHOUSE - NIGHT")
  await button(dialog, "Join previous scene").click()
  await dialog.getByLabel("Scene title").fill("The broken seal")
  await button(dialog, "Paste outline").click()
  const input = dialog.getByLabel("Story beats", { exact: true })
  await input.fill("Lights out\tThe lantern dims.\tKeep this column")
  await button(dialog, "Add").click()
  await expect(dialog.getByRole("alert")).toContainText("line 1")
  await input.fill("Lights out\tThe lantern dims.\nA second signal\tThe pilot answers from the north pier.")
  await button(dialog, "Add").click()
  await button(dialog, "Move down").click()
  await button(dialog, "Remove from selection · 03 · Lights out").click()
  await expect(dialog.locator(".bs-card")).toHaveCount(2)
  await button(dialog, "Undo").click()
  await expect(dialog.locator(".bs-card")).toHaveCount(3)
  await button(dialog, "Redo").click()
  await expect(dialog.locator(".bs-card")).toHaveCount(2)
  await button(dialog, "Undo").click()
  await expect(dialog.locator(".bs-main strong")).toHaveText([
    "The broken seal",
    "A second signal",
    "Lights out",
  ])
  await button(dialog, "Keep choices unchanged Playback").click()
  await page.getByRole("option", { name: "Insert on a choice" }).click()
  await expect(dialog.getByRole("combobox", { name: "Choice", exact: true })).toHaveValue(/Take the ferry/)
  await button(dialog, "Review sequence").click()
  await expect(dialog.locator(".bs-summary")).toContainText("Final translations to review · fr")
  await expect(dialog.locator(".bs-verdict").first()).toHaveText("New failures1")
  await button(dialog, "Compare tests").click()
  const impact = page.getByRole("dialog", { name: "Compare tests", exact: true })
  await expect(impact.locator(".ix-case")).toHaveCount(2)
  await button(impact, "Close").click()
  await expect(impact).toHaveCount(0)
  expect(await head()).toEqual(p)
  await button(dialog, "Create scenes · 3").click()
  await expect(dialog).toHaveCount(0)
  const saved = await head()
  expect(saved.revision).toBe(p.revision + 1)
  const [from, one, two, three] = saved.scenes
  expect(from.choices[0].target).toBe(one.id)
  expect(from.choices[1]).toEqual(p.scenes[0].choices[1])
  expect(one.choices[0].target).toBe(two.id)
  expect(two.choices[0].target).toBe(three.id)
  expect(three.choices[0].target).toBe("bank")
  expect(one.storylineIds).toEqual(["secret", "loss"])
  expect(one.synopsis).toBe("Nora reveals who sent the letter.\n\nNora promised never to cross the river.")
  expect(saved.storylines![1].beats.map((b) => b.sceneId)).toEqual([one.id, "third", two.id, three.id])
  await expect(page.locator("#b-" + one.blocks[0].id)).toBeVisible()
  await button(page, "Undo").click()
  await expect.poll(async () => (await head()).revision).toBe(p.revision + 2)
  expect((await head()).scenes).toEqual(p.scenes)
  expect((await head()).storylines).toEqual(p.storylines)
  await button(page, "Redo").click()
  await expect.poll(async () => (await head()).scenes).toEqual(saved.scenes)
})

test("build scenes on a narrow screen without touching playable choices or losing a draft", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { p, head } = await enter(page)
  await page.getByRole("tab", { name: "Storylines", exact: true }).click()
  await button(page, "Beat order").click()
  await page.setViewportSize({ width: 414, height: 760 })
  await button(page, "Build scenes").click()
  const dialog = page.getByRole("dialog", { name: "Build scenes", exact: true })
  await dialog.getByPlaceholder("Find unplaced beats").fill("sealed")
  const box = dialog.locator(".bs-source .world-search")
  expect(
    await box.evaluate((n) => n.clientWidth >= n.scrollWidth && n.querySelector("input")!.clientWidth > 120),
  ).toBe(true)
  await expect(dialog.locator(".modal__footer [aria-live]")).toBeVisible()
  expect(
    await button(dialog, "Keep choices unchanged Playback")
      .locator(".select__value")
      .evaluate((n) => n.scrollWidth <= n.clientWidth + 1),
  ).toBe(true)
  await button(dialog, "Add all matches · 1").click()
  await expect(dialog.locator(".bs-stack")).toBeVisible()
  await button(dialog, "Cancel").click()
  await button(page.getByRole("dialog", { name: "Discard this sequence?" }), "Cancel").click()
  await expect(dialog.locator(".bs-card")).toHaveCount(1)
  await dialog.getByLabel("Scene title").fill("")
  await expect(dialog.getByRole("alert")).toBeVisible()
  await expect(button(dialog, "Review sequence")).toBeDisabled()
  await button(dialog, "Undo").click()
  await button(dialog, "After Script order").click()
  await page.getByRole("option", { name: "Before", exact: true }).click()
  await button(dialog, "Review sequence").click()
  await expect(dialog.locator(".bs-summary")).toContainText("Keep choices unchanged")
  await button(dialog, "Edit").click()
  await expect(dialog.getByLabel("Scene title")).toHaveValue("The sealed letter")
  await button(dialog, "Review sequence").click()
  await button(dialog, "Create scenes · 1").click()
  await expect(dialog).toHaveCount(0)
  const saved = await head()
  expect(saved.startSceneId).toBe(p.scenes[0].id)
  expect(saved.scenes.slice(1)).toEqual(p.scenes)
  expect(saved.scenes[0].choices).toEqual([])
})

test("build scenes reviews the affected suite again after a collaborator adds a test", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { p, head } = await enter(page)
  await page.getByRole("tab", { name: "Storylines", exact: true }).click()
  await button(page, "Build scenes").click()
  const dialog = page.getByRole("dialog", { name: "Build scenes", exact: true })
  await button(dialog, "Add · The sealed letter").click()
  await button(dialog, "Keep choices unchanged Playback").click()
  await page.getByRole("option", { name: "Insert on a choice" }).click()
  await button(dialog, "Review sequence").click()
  await expect(dialog.locator(".bs-summary")).toContainText("Test cases · 2")
  await route(page, p, "More coverage", "turn")
  await button(dialog, "Create scenes · 1").click()
  await expect(dialog.getByRole("alert")).toContainText("Review the sequence again")
  expect(await head()).toEqual(p)
  await button(dialog, "Review sequence").click()
  await expect(dialog.locator(".bs-summary")).toContainText("Test cases · 3")
  await button(dialog, "Create scenes · 1").click()
  await expect(dialog).toHaveCount(0)
  expect((await head()).scenes).toHaveLength(p.scenes.length + 1)
})

async function largeCrossing(page: Page, film = sample()) {
  film.outline = film.scenes.map(({ id }) => ({ type: "scene", id }))
  const p = await invoke(page, "save", { project: film })
  const test = await route(page, p, "Night ferry", "cross")
  await route(page, p, "Harbour lights", "other0")
  const notes = growCastProject(p)
  const { id } = p
  await invoke(page, "expandScript", { id, revision: 1, project: p })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  return { p: { ...p, revision: 2 }, id, notes, test }
}

test("paged path insertion compares saved routes, retries once and preserves the original choice after growth", async ({
  page, signIn, browserName,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const { p, id, notes, test: baseline } = await largeCrossing(page)
  const requests: object[] = []
  const actions: string[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    actions.push(action)
    if (action === "applyScriptRoute") {
      requests.push(payload)
      if (requests.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  const form = await start(page, true)
  await expect(form.locator(".ip-impact")).toContainText("Final translations to review · 1")
  await expect(form.locator(".ip-impact")).not.toContainText("Harbour lights")
  await expect(form.getByLabel("Scene number")).toHaveValue("014A")
  await form.getByRole("combobox", { name: "Story beat" }).fill("sealed")
  await page.getByRole("option", { name: /The sealed letter/ }).click()
  await form.getByRole("combobox", { name: "Speaker" }).fill("Nora")
  await page.getByRole("option", { name: "Nora Dean" }).click()
  await form.getByLabel("Opening paragraph").fill("He knew the river would rise.")
  await button(form, "Compare tests").click()
  const impact = comparison(page)
  await expect(button(impact, "1 New failures")).toBeVisible()
  await expect(impact.locator(".ix-diff").last()).toContainText("The sealed letter")
  await expect(impact.locator(".ix-track")).toContainText("Take the ferry")
  await expect(impact.locator(".ix-track")).toContainText("North bank")
  const shots = process.env.PLOTEMA_PAGE_SHOTS
  if (shots) await page.screenshot({ path: shots + "/" + browserName + "-impact.png", animations: "disabled" })
  const player = page.locator(".script-playback")
  await impact.getByRole("button", { name: /^Original · Step 1/ }).click()
  await expect(player.locator("header strong")).toHaveText("North bank")
  await button(player, "Back to comparison").click()
  await impact.getByRole("button", { name: /^Draft · Step 1/ }).click()
  await expect(player).toContainText("He knew the river would rise.")
  await expect(button(player, "Story tests")).toHaveCount(0)
  await button(player, "Continue").click()
  await expect(player.locator("header strong")).toHaveText("North bank")
  await button(player, "Undo").click()
  await expect(player.locator("header strong")).toHaveText("The sealed letter")
  await button(player, "Back to comparison").click()
  await button(impact, "Back").click()
  await expect(form.getByLabel("Opening paragraph")).toHaveValue("He knew the river would rise.")
  await button(form, "Insert scene").click()
  await expect(form).toHaveCount(0)
  expect(requests).toHaveLength(2)
  expect(requests[0]).toEqual(requests[1])
  expect(requests[0]).toMatchObject({ choiceId: "cross", revision: 2, targetId: "bank" })
  expect(requests[0]).not.toHaveProperty("project")
  await expect(page.locator(".pg-scroll")).toContainText("He knew the river would rise.")
  const saved = page.locator(".pg-wording")
  await expect(saved).toContainText("Insert scene on path")
  await button(saved, "Undo").click()
  await button(saved, "Redo").click()
  await expect(button(saved, "Undo")).toBeEnabled()
  for (const action of ["get", "save", "compactScript", "copyScript", "sceneInsertApply"])
    expect(actions).not.toContain(action)
  const suite = await invoke<StoryTest[]>(page, "storyTestList", { id, revision: 5 })
  expect(suite).toContainEqual(baseline)
  await invoke(page, "saveScriptCards", { id, revision: 5, notes })
  const restored = await invoke(page, "compactScript", { id, revision: 6 })
  expect(restored.id).toBe(id)
  const arrival = restored.scenes[1]
  expect(restored.scenes[0].choices[0]).toEqual({ ...p.scenes[0].choices[0], target: arrival.id,
    translations: { fr: { text: "Prendre le ferry", status: "review" } } })
  expect(restored.scenes[0].choices.slice(1)).toEqual(p.scenes[0].choices.slice(1))
  expect(arrival.choices[0].target).toBe("bank")
  expect(arrival.blocks[0]).toMatchObject({speaker:"keeper",text:"He knew the river would rise."})
  expect(restored.storylines![0].beats[0].sceneId).toBe(arrival.id)
  expect(restored.scenes[519].blocks).toEqual(p.scenes[518].blocks)
})

test("paged path insertion from the story map protects a changed choice and refreshes the test list", async ({
  page, signIn,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  const { p, id } = await largeCrossing(page)
  await button(page, "Story map").click()
  const map = page.getByRole("dialog", { name: "Story map", exact: true })
  await map.locator(".graph-choice").filter({hasText:"Take the ferry"}).first().click()
  const editor = page.getByRole("dialog", { name: "Edit choice", exact: true })
  const insert = button(editor, "Insert scene on path")
  await editor.getByLabel("Choice text").fill("Board at dawn")
  await expect(insert).toBeDisabled()
  const vary = button(editor, "Create reply variant")
  await expect(vary).toBeDisabled()
  await editor.getByLabel("Choice text").fill("Take the ferry")
  await vary.click()
  const reply = variant(page)
  await expect(button(reply, "Create variant")).toBeEnabled()
  await button(reply, "Cancel").click()
  await expect(editor.getByLabel("Choice text")).toHaveValue("Take the ferry")
  await insert.click()
  const form = modal(page)
  await expect(form.locator(".ip-impact")).toContainText("Night ferry")
  await form.getByLabel("Title", {exact:true}).fill("West gate")
  await route(page, p, "Passing the gate", "cross")
  await button(form, "Insert scene").click()
  await expect(form.getByRole("alert")).toContainText("Refresh the preview")
  await button(form, "Recheck").click()
  await expect(form).toContainText("Passing the gate")
  await expect(form.getByLabel("Title", {exact:true})).toHaveValue("West gate")
  await button(form, "Insert scene").click()
  await expect(map).toHaveCount(0)
  await expect(page.locator(".pg-wording")).toContainText("Insert scene on path")
  const first = await invoke<{scene: Project["scenes"][number]}>(page,"scriptScene",
    { id, revision:3, sceneId:p.scenes[0].id, position:0 })
  expect(first.scene.choices[0].label).toBe("Take the ferry")
  expect(first.scene.choices[0].target).not.toBe("bank")
})

test("paged reply variant keeps a shared original and rehearses copied exits before saving after growth", async ({
  page, signIn, browserName,
}) => {
  test.setTimeout(90000)
  await signIn(page, "editor")
  if (browserName !== "chromium") await page.setViewportSize({ width: 900, height: 660 })
  const film = replyProject()
  film.scenes[1].notes = "Private location notes"
  // Head inland already leads to the third scene. Give Turn back its own ending.
  film.scenes.push({ ...makeScene("The last boat"), id: "ending", productionNumber: "017" })
  film.scenes[0].choices.find((c) => c.id === "turn")!.target = "ending"
  const { p, id, notes, test: baseline } = await largeCrossing(page, film)
  const actions: string[] = []
  const attempts: object[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    actions.push(action)
    if (action === "applyScriptRoute") {
      attempts.push(payload)
      if (attempts.length === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort("failed")
      }
    }
    await route.continue()
  })
  await button(page, "Edit choice · Turn back").click()
  const editor = page.getByRole("dialog", { name: "Edit choice", exact: true })
  await expect(button(editor, "Insert scene on path")).toBeEnabled()
  await expect(button(editor, "Create reply variant")).toHaveCount(0)
  await button(editor, "Cancel").click()
  await button(page, "Edit choice · Take the ferry").click()
  const start = button(editor, "Create reply variant")
  await expect(start).toBeEnabled()
  await expect(start).toBeInViewport()
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({path: process.env.PLOTEMA_PAGE_SHOTS + "/" + browserName + "-choice.png", animations:"disabled"})
  await editor.getByLabel("Choice text").fill("Wait for the boat")
  await expect(start).toBeDisabled()
  await editor.getByLabel("Choice text").fill("Take the ferry")
  const load = page.waitForResponse((response) =>
    response.url().endsWith("/api/call") && response.request().postDataJSON().action === "scriptRoutePreview")
  await start.click()
  const projection = await (await load).text()
  expect(projection).not.toContain("Private location notes")
  expect(projection).not.toContain("A foghorn sounds twice.")
  expect(projection).not.toContain("Le pont est fermé.")
  const form = variant(page)
  const save = button(form, "Create variant")
  await expect(form.locator(".rv-links").last()).toContainText("The sealed letter")
  await expect(form.locator(".rv-links").last()).toContainText("Return to the pier")
  await expect(form.locator(".rv-links").first()).toContainText("This variant")
  await expect(form.locator(".ip-impact")).toContainText("Final translations to review · 1")
  const other = form.locator(".ip-incoming").getByRole("checkbox", { name: /Follow the lights/ })
  await other.press("Space")
  await expect(form.getByRole("alert")).toContainText("Leave at least one path")
  await expect(save).toBeDisabled()
  await other.press("Space")
  await form.getByLabel("Title", { exact: true }).fill("The night crossing")
  const text = "The gate is still open. Hurry."
  const speech = form.getByLabel("01 · Nora Dean", { exact: true })
  await speech.fill(text)
  await form.getByRole("checkbox", { name: /Storyboard/ }).press("Space")
  await form.getByRole("checkbox", { name: /Breakdown/ }).press("Space")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({path: process.env.PLOTEMA_PAGE_SHOTS + "/" + browserName + "-variant.png", animations:"disabled"})
  await button(form, "Compare tests").click()
  const report = comparison(page)
  await report.getByRole("button", { name: /^Draft · Step 1/ }).click()
  const player = page.locator(".script-playback")
  await expect(player).toContainText(text)
  await button(player, "Ask about the letter").click()
  await button(player, "Head inland").click()
  await expect(player.locator("header strong")).toHaveText("The road inland")
  await button(player, "Back to comparison").click()
  await button(report, "Back").click()
  await expect(speech).toHaveValue(text)
  expect(attempts).toEqual([])
  await save.click()
  await expect(form).toHaveCount(0)
  await expect(page.locator(".pg-scroll")).toContainText(text)
  expect(attempts).toHaveLength(2)
  expect(attempts[0]).toEqual(attempts[1])
  expect(attempts[0]).toMatchObject({ variant: true, choiceId: "cross", revision: 2 })
  const bar = page.locator(".pg-wording")
  await expect(bar).toContainText("Create reply variant")
  await button(bar, "Undo").click()
  await button(bar, "Redo").click()
  await expect(button(bar, "Undo")).toBeEnabled()
  for (const action of ["get", "save", "compactScript", "copyScript", "sceneInsertApply"])
    expect(actions).not.toContain(action)
  expect(await invoke<StoryTest[]>(page, "storyTestList", { id, revision: 5 })).toContainEqual(baseline)
  await invoke(page, "saveScriptCards", { id, revision: 5, notes })
  const restored = await invoke(page, "compactScript", { id, revision: 6 })
  const [pier, copy, original] = restored.scenes
  expect(restored.id).toBe(id)
  expect(original).toEqual(p.scenes[1])
  expect(pier.choices[0].target).toBe(copy.id)
  expect(pier.choices[1].target).toBe(original.id)
  expect(copy.blocks[0]).toMatchObject({ text, meta: { voice: "pending", status: "draft",
    translations: { fr: { text: "Le pont est fermé.", status: "draft" } } } })
  expect(copy.choices[0].target).toBe(copy.id)
  expect(copy.choices[1].prior!.tests[0].choice).toBe(copy.choices[0].id)
  expect(copy.shots![0].panels[0].lineId).toBe(copy.blocks[0].id)
  expect(restored.breakdown?.at(-1)?.anchor.blockId).toBe(copy.blocks[1].id)
  expect(restored.storylines![0].beats[0].sceneId).toBe(original.id)
})
