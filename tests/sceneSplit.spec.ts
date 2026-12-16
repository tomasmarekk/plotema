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

function story(omitted: boolean) {
  const p = makeProject("Night Service", "The conductor's key")
  const [s] = p.scenes
  s.heading = "INT. NIGHT TRAIN – DINING CAR"
  s.synopsis = "An envelope changes hands."
  s.productionNumber = "018"
  if (omitted) s.omitted = true
  p.characters = [{ id: "lucy", name: "Lucy", color: "#80aaff", description: "" }]
  s.castIds = ["lucy"]
  s.blocks = [
    {
      ...makeBlock("action", "A whistle sounds. The last waiter leaves."),
      id: "bell",
      timing: { durationMs: 3500 },
    },
    {
      ...makeBlock("dialogue", "We have three minutes before the tunnel."),
      id: "time",
      speaker: "lucy",
      timing: { durationMs: 4100 },
    },
    {
      ...makeBlock("action", "Lucy slides a sealed envelope under the door."),
      id: "door",
      timing: { durationMs: 3200 },
    },
    {
      ...makeBlock("dialogue", "Keep it out of the light."),
      id: "light",
      speaker: "lucy",
      timing: { durationMs: 2750 },
      meta: { voice: "recorded", translations: { fr: { text: "À l’abri de la lumière.", status: "final" } } },
    },
  ]
  s.choices = [
    { ...makeChoice("bridge", "Follow Lucy"), id: "follow" },
    { ...makeChoice("stop", "Stay behind"), id: "wait" },
  ]
  p.scenes.push(
    { ...makeScene("The crossing"), id: "bridge", productionNumber: "019" },
    { ...makeScene("Platform six"), id: "stop", productionNumber: "020" },
  )
  p.storylines = [
    {
      id: "track",
      title: "Dead letter",
      summary: "",
      color: "#94adff",
      status: "draft",
      beats: ["The signal", "The handoff"].map((title, i) => ({
        id: "beat" + i,
        title,
        sceneId: s.id,
        description: "",
        status: "draft" as const,
      })),
    },
  ]
  const base = { framing: "Wide", movement: "", lens: "", setup: "A", minutes: 15, notes: "", castIds: [] }
  const frame = { durationMs: 400, action: "" }
  s.shots = [
    {
      ...base,
      id: "master",
      title: "Dining car master",
      panels: [
        { ...frame, id: "a", lineId: "time" },
        { ...frame, id: "b", lineId: "door" },
        { ...frame, id: "c" },
      ],
    },
    { ...base, id: "detail", title: "Insert · brass key", panels: [{ ...frame, id: "d" }] },
  ]
  return p
}

async function enter(page: Page, omitted = false) {
  const p = await invoke(page, "save", { project: story(omitted) })
  const ref = { id: p.id, revision: p.revision }
  await invoke(page, "storyTestSave", {
    ...ref,
    name: "Last train to the coast",
    notes: "",
    route: { start: "", initial: [], initialValues: {}, path: ["follow"] },
  })
  await button(page, "Refresh projects").click()
  await button(page, p.title).click()
  return { p, head: () => invoke(page, "get", { id: p.id }) }
}
async function split(page: Page) {
  const row = page.locator(".manuscript .paragraph").nth(1)
  await row.hover()
  await row.locator("button.grip").click()
  await page.getByRole("menuitem", { name: "Split scene after this line" }).click()
  const modal = page.getByRole("dialog", { name: "Split scene after this line" })
  await modal.getByLabel("Title").fill("The envelope")
  await expect(modal).toContainText("Last train to the coast")
  return modal
}
async function shot(page: Page, name: string) {
  if (!process.env.PLOTEMA_SPLIT_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: "target/scene-split" + name + ".png", animations: "disabled" })
}
test("preview the cut, move a beat, divide the storyboard, then undo and redo one revision", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { p, head } = await enter(page)
  const modal = await split(page)
  await expect(modal).toContainText("00:07.600")
  await expect(modal).toContainText("00:05.950")
  await expect(modal).toContainText("2/3")
  const number = modal.getByLabel("Scene number")
  await expect(number).toHaveValue("018A")
  await number.fill("019")
  await expect(button(modal, "Create")).toBeDisabled()
  await number.fill("018A")
  for (const name of [/The handoff/, /brass key/]) await modal.getByRole("checkbox", { name }).press("Space")
  await shot(page, "")
  expect(await head()).toEqual(p)
  await button(modal, "Create").click()
  await expect(modal).toHaveCount(0)
  const result = await head()
  expect(result.revision).toBe(2)
  const [one, two] = result.scenes
  expect(one.shots![0].panels.map((f) => f.id)).toEqual(["a"])
  expect(two.shots!.flatMap((s) => s.panels.map((f) => f.id))).toEqual(["b", "c", "d"])
  expect(two.shots!.map((s) => s.minutes)).toEqual([0, 15])
  expect(two.castIds).toEqual(["lucy"])
  expect(two.blocks).toEqual(p.scenes[0].blocks.slice(2))
  expect(two.choices).toEqual(p.scenes[0].choices)
  expect(one.choices[0].target).toEqual(two.id)
  expect(result.storylines![0].beats.map((b) => b.sceneId)).toEqual([one.id, two.id])
  const tests = await invoke<{ scenes: string[] }[]>(page, "storyTestList", { id: p.id, revision: 2 })
  expect(tests[0].scenes).toEqual([one.id, "bridge"])
  await button(page, "Undo").click()
  await expect.poll(async () => (await head()).revision).toBe(3)
  expect((await head()).scenes).toEqual(p.scenes)
  await button(page, "Redo").click()
  await expect.poll(async () => (await head()).revision).toBe(4)
  expect((await head()).scenes).toEqual(result.scenes)
})
test("preview flushes queued typing and opens at the cut without splitting on cancel", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { head } = await enter(page)
  const text = "The engine slows. ".repeat(120) + "One last whistle."
  await page.locator(".manuscript .paragraph textarea").nth(1).fill(text)
  const modal = await split(page)
  const before = modal.locator(".split-text").first()
  await expect(before).toHaveText("Lucy · " + text)
  await expect
    .poll(() =>
      before.evaluate(
        (el) => el.scrollTop > 0 && Math.abs(el.scrollHeight - el.scrollTop - el.clientHeight) <= 1,
      ),
    )
    .toBe(true)
  await button(modal, "Cancel").click()
  const result = await head()
  expect(result.revision).toBe(2)
  expect(result.scenes).toHaveLength(3)
  expect(result.scenes[0].blocks[1].text).toBe(text)
})

test("omitted text remains omitted at narrow widths in the light theme", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { head } = await enter(page, true)
  await button(page, "Settings").click()
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Dark / })
    .click()
  await page.getByRole("option", { name: "Light", exact: true }).click()
  await button(page.getByRole("dialog", { name: "Settings" }), "Close").click()
  const modal = await split(page)
  await expect(modal).toContainText("Both scenes will remain omitted.")
  await shot(page, "-light")
  for (const width of [930, 680, 390]) {
    await page.setViewportSize({ width, height: 655 })
    await expect
      .poll(() =>
        modal.evaluate((el) =>
          Array.from(el.querySelectorAll(".modal__body,.split-review,.split-columns")).every(
            (x) => x.scrollWidth <= x.clientWidth + 1,
          ),
        ),
      )
      .toBe(true)
  }
  await modal.getByLabel("Scene number").fill("")
  await expect(button(modal, "Create")).toBeDisabled()
  await modal.getByLabel("Scene number").fill("018B")
  await button(modal, "Create").click()
  await expect(modal).toHaveCount(0)
  expect((await head()).scenes.slice(0, 2).map((s) => [s.productionNumber, s.omitted])).toEqual([
    ["018", true],
    ["018B", true],
  ])
})
test("a second writer saving during preview cannot be overwritten by the split", async ({
  page,
  signIn,
  browser,
}) => {
  await signIn(page, "editor")
  const { p, head } = await enter(page)
  const { owner, version } = await invoke<{ owner: string; version: number }>(page, "projectAccess", {
    id: p.id,
  })
  await invoke(page, "updateProjectAccess", {
    id: p.id,
    owner,
    version,
    members: [{ username: users.successor.username, access: "editor" }],
  })
  const peer = await browser.newPage()
  try {
    await signIn(peer, "successor")
    const modal = await split(page)
    p.scenes[0].notes = "Review the envelope prop."
    const saved = await invoke(peer, "save", { project: p }, "successor")
    await button(modal, "Create").click()
    await expect(modal.getByRole("alert")).toBeVisible()
    expect(await head()).toEqual(saved)
    await button(modal, "Cancel").click()
    await expect(page.locator(".manuscript .paragraph")).toHaveCount(4)
  } finally {
    await peer.close()
  }
})
