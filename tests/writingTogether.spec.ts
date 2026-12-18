import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { example } from "../src/example"
import { button, test, users } from "./accountServer"

test.use({ managed: true, trace: "off", video: "off", screenshot: "off" })

const room = (p: Page) => p.getByRole("dialog", { name: "Write together", exact: true })
const line = (p: Page) => room(p).getByRole("textbox", { name: "Shared paragraph" })
const hello = "Are the lamps still lit?"
const member = async (page: Page, id: string, enable = true) => {
  const { version } = await api(page, "projectAccess", { id })
  await api(page, "updateProjectAccess", {
    id,
    version,
    owner: users.admin.username,
    members: enable ? [{ username: users.editor.username, access: "editor" }] : [],
  })
}
async function api(page: Page, action: string, payload: object) {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, payload, username: users.admin.username },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}
async function join(p: Page) {
  await button(p, "Write together").click()
  await button(room(p), "Join session").click()
  await expect(line(p)).toBeVisible()
}
async function inSync(p: Page) {
  await expect(room(p).locator(".wt-status")).toContainText("In sync")
}
async function holdOffer(page: Page) {
  let release!: () => void
  let started = false
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route("**/api/call", async (route) => {
    const req = route.request().postDataJSON()
    if (!started && req.action === "writeTogether" && req.payload.op.edit) {
      started = true
      await wait
    }
    await route.fallback()
  })
  return { wait: () => expect.poll(() => started).toBe(true), release }
}

async function shot(page: Page, name: string) {
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/" + name + ".png",
      animations: "disabled",
    })
}

test("full script shares one selected paragraph only after joining and adopts it as a normal undoable edit", async ({
  page,
  signIn,
  browser,
}) => {
  await signIn(page, "admin")
  const project = example()
  project.scenes[0].blocks[2].text = hello
  const original = await api(page, "save", { project })
  await member(page, project.id)
  const peer = await browser.newPage()
  try {
    await signIn(peer, "editor")
    await button(page, "Refresh projects").click()
    const local = (page: Page) =>
      page.locator(".manuscript").getByRole("textbox", { name: "Dialogue 3", exact: true })
    for (const p of [page, peer]) {
      await button(p, project.title).click()
      await local(p).focus()
    }
    const sent: object[] = []
    page.on("request", (request) => {
      if (request.url().endsWith("/api/call")) {
        const body = request.postDataJSON()
        if (body.action === "writeTogether") sent.push(body.payload)
      }
    })
    await button(page, "Write together").click()
    await expect(room(page)).toContainText(hello)
    expect(sent).toHaveLength(0)
    await button(room(page), "Join session").click()
    await expect(line(page)).toHaveValue(hello)
    expect(JSON.stringify(sent)).not.toContain(hello)
    await join(peer)
    await expect(room(page).locator(".wt-people")).toContainText("Alex Martin")
    await line(peer).fill("All three are lit.")
    await expect(line(page)).toHaveValue("All three are lit.")
    await expect(local(page)).toHaveValue(hello)
    const before = await api(page, "get", { id: project.id })
    expect(before.revision).toBe(original.revision)
    await shot(page, "full")
    await button(room(page), "Use in script").click()
    await expect(local(page)).toHaveValue("All three are lit.")
    await local(page).press("Control+z")
    await expect(local(page)).toHaveValue(hello)
    await expect(line(peer)).toHaveValue("All three are lit.")
  } finally {
    await peer.close()
  }
})

const scene = {
  id: "hall",
  title: "Signal room",
  heading: "INT. SIGNAL ROOM – NIGHT",
  status: "draft",
  synopsis: "",
  notes: "The third lamp is a decoy.",
  blocks: [
    { id: "first", kind: "action", speaker: "", text: "Rain clatters against the windows." },
    { id: "call", kind: "dialogue", speaker: "eli", text: hello, meta: { voice: "recorded" } },
  ],
  choices: [],
}
const script = [
  {
    format: "plotema-script/1",
    sceneCount: 1,
    project: {
      id: "beacon",
      title: "Last Watch",
      revision: 0,
      updatedAt: 0,
      scenes: [],
      characters: [{ id: "eli", name: "Eli", description: "", color: "#22aa88" }],
    },
  },
  scene,
]
  .map((item) => JSON.stringify(item))
  .join("\n")
const original = (p: Page) => p.locator("#scene-write-call")
const read = (p: Page, revision: number) =>
  api(p, "scriptScene", { id: "beacon", revision, position: 0, sceneId: "hall" })
async function open(page: Page) {
  await button(page, "Last Watch").click()
  await button(page, "Edit scene").click()
  await original(page).focus()
}

test.describe("paged writing", () => {
  test.use({ pagedScript: script })
  test("concurrent edits merge, keep the selection, protect a private line and save just once", async ({
    page,
    signIn,
    browser,
  }) => {
    await signIn(page, "admin")
    await member(page, "beacon")
    const peer = await browser.newPage()
    try {
      await signIn(peer, "editor")
      await open(page)
      await open(peer)
      const requests: object[] = []
      page.on("request", (r) => {
        if (r.url().endsWith("/api/call") && r.postDataJSON().action === "writeTogether")
          requests.push(r.postDataJSON().payload)
      })
      const action = page.locator("#scene-write-first")
      await action.fill("Private stage direction.")
      await button(page, "Write together").click()
      await expect(button(room(page), "Join session")).toBeDisabled()
      await button(room(page), "Close").click()
      await original(page).focus()
      await join(page)
      await join(peer)
      await expect(line(peer)).toHaveValue(hello)
      // Hold one writer's offer until another edit has actually committed.
      let release!: () => void
      const wait = new Promise<void>((r) => {
        release = r
      })
      let hold = true
      await page.route("**/api/call", async (route) => {
        const req = route.request().postDataJSON()
        if (hold && req.action === "writeTogether" && req.payload.op.edit) {
          hold = false
          await wait
        }
        await route.continue()
      })
      await line(page).fill("Are all lamps still lit?")
      await expect.poll(() => hold).toBe(false)
      await line(peer).fill("Are the lamps still on?")
      await inSync(peer)
      release()
      await expect(line(page)).toHaveValue("Are all lamps still on?")
      await expect(line(peer)).toHaveValue("Are all lamps still on?")
      await line(page).focus()
      await line(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(8, 13, "backward"))
      await line(peer).fill("Eli, are all lamps still on?")
      await expect(line(page)).toHaveValue("Eli, are all lamps still on?")
      await expect(line(page)).toBeFocused()
      expect(
        await line(page).evaluate((el: HTMLTextAreaElement) => [
          el.selectionStart,
          el.selectionEnd,
          el.selectionDirection,
        ]),
      ).toEqual([13, 18, "backward"])
      await shot(page, "together")
      await line(page).press("Control+z")
      await expect(line(page)).toHaveValue("Eli, are the lamps still on?")
      await expect(line(peer)).toHaveValue("Eli, are the lamps still on?")
      await button(room(page), "Redo").click()
      await expect(line(peer)).toHaveValue("Eli, are all lamps still on?")
      expect(JSON.stringify(requests)).not.toContain("Private stage direction.")
      expect(JSON.stringify(requests)).not.toContain(scene.notes)
      expect((await read(page, 1)).scene.blocks[1].text).toBe(hello)
      await button(room(page), "Use in script").click()
      await expect(original(page)).toHaveValue("Eli, are all lamps still on?")
      await expect(action).toHaveValue("Private stage direction.")
      await original(page).press("Control+s")
      await expect(page.locator(".sw-state")).toContainText("Saved")
      const saved = (await read(page, 2)).scene
      expect(saved.blocks[1].text).toBe("Eli, are all lamps still on?")
      expect(saved.blocks[1].meta.voice).toBe("pickup")
      expect(saved.blocks[0].text).toBe("Private stage direction.")
    } finally {
      await peer.close()
    }
  })
})

test.describe("sharing safeguards", () => {
  test.use({ pagedScript: script })

  test("two missed updates around the selected word preserve local undo, redo and both remote edits", async ({
    page,
    signIn,
    browser,
  }) => {
    await signIn(page, "admin")
    await member(page, "beacon")
    const peer = await browser.newPage()
    try {
      await signIn(peer, "editor")
      for (const p of [page, peer]) {
        await open(p)
        await join(p)
      }
      const held = await holdOffer(page)
      const input = line(page)
      await input.fill("Are the beacons still lit?")
      await held.wait()
      await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(8, 15, "backward"))
      await line(peer).fill("Were the lamps still lit?")
      await inSync(peer)
      await line(peer).fill("Were the lamps still burning?")
      await inSync(peer)
      held.release()
      await expect(input).toHaveValue("Were the beacons still burning?")
      await expect(line(peer)).toHaveValue("Were the beacons still burning?")
      await expect(room(page).locator(".wt-choice")).toHaveCount(0)
      expect(
        await input.evaluate((el: HTMLTextAreaElement) => [
          el.value.slice(el.selectionStart, el.selectionEnd),
          el.selectionDirection,
        ]),
      ).toEqual(["beacons", "backward"])
      await input.press("Control+z")
      await expect(line(peer)).toHaveValue("Were the lamps still burning?")
      await input.press("Control+Shift+z")
      await expect(line(peer)).toHaveValue("Were the beacons still burning?")
      await expect(original(page)).toHaveValue(hello)
    } finally {
      await peer.close()
    }
  })

  test("combine just the contested words, refresh a live review, then undo only the decision", async ({
    page,
    signIn,
    browser,
  }) => {
    await signIn(page, "admin")
    await member(page, "beacon")
    const peer = await browser.newPage()
    try {
      await signIn(peer, "editor")
      for (const p of [page, peer]) {
        await open(p)
        await join(p)
      }
      const held = await holdOffer(page)
      await line(page).fill("Are our lamps still bright?")
      await held.wait()
      await line(peer).fill("Were those lamps still dark?")
      await inSync(peer)
      held.release()
      const compare = button(room(page), "Combine wording")
      await compare.click()
      const panel = page.getByRole("dialog", { name: "Combine wording", exact: true })
      const publish = button(panel, "Share combined text")
      await expect(publish).toBeDisabled()
      await expect(panel.locator(".mw-preview")).toBeVisible()
      await button(panel, "My draft · our").click()
      await expect(publish).toBeDisabled()
      await expect(line(peer)).toHaveValue("Were those lamps still dark?")
      await button(panel, "Next unresolved").click()
      await button(panel, "Shared paragraph · dark").click()
      await expect(publish).toBeEnabled()
      await expect(panel.locator(".mw-preview")).toHaveText("Were our lamps still dark?")
      await shot(page, "word-choices")
      const incoming = "Were those lamps still dark? Check again."
      await line(peer).fill(incoming)
      await inSync(peer)
      await expect(panel.getByRole("alert")).toContainText("The shared wording changed.")
      await expect(panel.getByText("Ready to review")).toHaveCount(0)
      await expect(publish).toBeDisabled()
      await page.setViewportSize({ width: 390, height: 760 })
      await shot(page, "update-while-reviewing")
      await button(panel, "Refresh comparison").click()
      await expect(panel.locator(".mw-preview")).toHaveText("Were our lamps still dark? Check again.")
      await expect(publish).toBeEnabled()
      await publish.click()
      await expect(panel).toHaveCount(0)
      await expect(line(peer)).toHaveValue("Were our lamps still dark? Check again.")
      await expect(original(page)).toHaveValue(hello)
      await inSync(page)
      await button(room(page), "Undo").click()
      await expect(line(peer)).toHaveValue(incoming)
      await button(room(page), "Redo").click()
      await expect(line(peer)).toHaveValue("Were our lamps still dark? Check again.")
      await inSync(page)
      await button(room(page), "Use in script").click()
      await expect(original(page)).toHaveValue("Were our lamps still dark? Check again.")
      expect((await read(page, 1)).scene.blocks[1].text).toBe(hello)
    } finally {
      await peer.close()
    }
  })

  test("a final change after review cannot be overwritten by a delayed approval", async ({
    page,
    signIn,
    browser,
  }) => {
    await signIn(page, "admin")
    await member(page, "beacon")
    const peer = await browser.newPage()
    try {
      await signIn(peer, "editor")
      for (const p of [page, peer]) {
        await open(p)
        await join(p)
      }
      const held = await holdOffer(page)
      await line(page).fill("Are the beacons still lit?")
      await held.wait()
      await line(peer).fill("Were the lights still lit?")
      await inSync(peer)
      held.release()
      const panel = page.getByRole("dialog", { name: "Combine wording", exact: true })
      await button(room(page), "Combine wording").click()
      await button(panel, "My draft · beacons").click()
      const delayed = await holdOffer(page)
      await button(panel, "Share combined text").click()
      await delayed.wait()
      const newest = "Were the lights still lit? Listen."
      await line(peer).fill(newest)
      await inSync(peer)
      delayed.release()
      await expect(room(page).locator(".wt-choice")).toContainText(newest)
      await expect(line(page)).toHaveValue("Were the beacons still lit?")
      await expect(line(peer)).toHaveValue(newest)
      await expect(button(room(page), "Use in script")).toBeDisabled()
      await button(room(page), "Combine wording").click()
      await expect(panel.locator(".mw-preview")).toHaveText("Were the beacons still lit? Listen.")
      await button(panel, "Cancel").click()
      await expect(line(page)).toHaveValue("Were the beacons still lit?")
      await expect(line(peer)).toHaveValue(newest)
      await expect(original(page)).toHaveValue(hello)
    } finally {
      await peer.close()
    }
  })

  test("access removal closes the open comparison and excludes the room from recovery", async ({
    page,
    signIn,
    browser,
  }) => {
    await signIn(page, "admin")
    await member(page, "beacon")
    const peer = await browser.newPage()
    try {
      await signIn(peer, "editor")
      await open(peer)
      await peer.locator("#scene-write-first").fill("Separate private change.")
      await original(peer).focus()
      await join(peer)
      await open(page)
      await join(page)
      const held = await holdOffer(peer)
      await line(peer).fill("Are the torches still lit?")
      await held.wait()
      await line(page).fill("Are the lights still lit?")
      await inSync(page)
      held.release()
      await button(room(peer), "Combine wording").click()
      const panel = peer.getByRole("dialog", { name: "Combine wording", exact: true })
      await button(panel, "My draft · torches").click()
      await expect(button(panel, "Share combined text")).toBeEnabled()
      await member(page, "beacon", false)
      await expect(panel).toHaveCount(0)
      await expect(room(peer)).toHaveCount(0)
      const saving = peer.waitForEvent("download")
      await button(peer, "Download draft").click()
      const body = await readFile(await (await saving).path(), "utf8")
      expect(body).toContain("Separate private change.")
      expect(body).not.toMatch(/torches|lights/)
      expect((await read(page, 1)).scene.blocks[1].text).toBe(hello)
    } finally {
      await peer.close()
    }
  })

  test("an overlapping change requires a choice, a newer offer requires another look, and cursors need two opt-ins", async ({
    page,
    signIn,
    browser,
  }) => {
    await signIn(page, "admin")
    await member(page, "beacon")
    const peer = await browser.newPage()
    try {
      await signIn(peer, "editor")
      for (const p of [page, peer]) {
        await open(p)
        await join(p)
      }
      const cursor = (p: Page) => room(p).getByRole("checkbox", { name: "Share my cursor" })
      await expect(cursor(page)).not.toBeChecked()
      await cursor(peer).press("Space")
      await line(peer).focus()
      await line(peer).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(9, 9))
      const mark = room(page).locator(".sa-caret")
      await expect(mark).toHaveCount(0)
      await cursor(page).press("Space")
      await expect(mark).toBeVisible()
      await expect(mark).toBeInViewport()
      await cursor(page).press("Space")
      await expect(mark).toHaveCount(0)
      let pause = true
      let release!: () => void
      const wait = new Promise<void>((r) => {
        release = r
      })
      await page.route("**/api/call", async (route) => {
        const req = route.request().postDataJSON()
        if (pause && req.action === "writeTogether" && req.payload.op.edit) {
          pause = false
          await wait
        }
        await route.continue()
      })
      await line(page).fill("My local wording")
      await expect.poll(() => pause).toBe(false)
      await line(peer).fill("Their shared wording")
      await inSync(peer)
      release()
      await expect(room(page).locator(".wt-choice")).toContainText("Their shared wording")
      await expect(line(page)).toHaveValue("My local wording")
      await expect(button(room(page), "Use in script")).toBeDisabled()
      await page.setViewportSize({ width: 390, height: 812 })
      await shot(page, "overlap")
      await button(room(page), "Keep mine").click()
      await expect(line(peer)).toHaveValue("My local wording")
      await inSync(page)
      // Hold the next read so the button can only confirm a stale version.
      let stopped = false,
        pass!: () => void
      const delayed = new Promise<void>((r) => {
        pass = r
      })
      await page.route("**/api/call", async (route) => {
        if (!stopped && route.request().postDataJSON().action === "writeTogether") {
          stopped = true
          await delayed
        }
        await route.continue()
      })
      await expect.poll(() => stopped).toBe(true)
      await button(room(page), "Use in script").click()
      await line(peer).fill("A last-minute question.")
      await inSync(peer)
      pass()
      await expect(line(page)).toHaveValue("A last-minute question.")
      await expect(room(page).getByRole("alert")).toContainText("The shared wording changed.")
      await expect(original(page)).toHaveValue(hello)
      await button(room(page), "Use in script").click()
      await expect(original(page)).toHaveValue("A last-minute question.")
      expect((await read(page, 1)).scene.blocks[1].text).toBe(hello)
    } finally {
      await peer.close()
    }
  })

  test("replay after a lost acknowledgement cannot duplicate or discard typing and the last departure clears the draft", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await open(page)
    await join(page)
    let lost = false
    const offers: { text: string; number: number }[] = []
    await page.route("**/api/call", async (route) => {
      const req = route.request().postDataJSON()
      if (req.action === "writeTogether" && req.payload.op.edit) {
        offers.push(req.payload.op.edit)
        if (!lost) {
          const response = await route.fetch()
          expect(response.ok()).toBe(true)
          lost = true
          return route.abort()
        }
      }
      await route.continue()
    })
    await line(page).fill("All clear")
    await expect(room(page)).toContainText("Connection interrupted")
    await line(page).fill("All clear 👩‍🚀")
    await inSync(page)
    expect(offers[0]).toEqual(offers[1])
    expect(offers.at(-1)?.text).toBe("All clear 👩‍🚀")
    await button(room(page), "Close").click()
    await expect(room(page).getByRole("alert")).toContainText("Leave without")
    const left = page.waitForResponse(
      (r) => r.url().endsWith("/api/call") && r.request().postDataJSON().payload?.op?.kind === "leave",
    )
    await button(room(page), "Close").click()
    expect((await left).ok()).toBe(true)
    await original(page).focus()
    await join(page)
    await expect(line(page)).toHaveValue(hello)
  })

  test("a revoked participant cannot adopt the shared line and recovers only other private writing", async ({
    page,
    browser,
    signIn,
  }) => {
    await signIn(page, "admin")
    await member(page, "beacon")
    const peer = await browser.newPage()
    try {
      await signIn(peer, "editor")
      await open(peer)
      await peer.locator("#scene-write-first").fill("Local work.")
      await original(peer).focus()
      await join(peer)
      await open(page)
      await join(page)
      await line(page).fill("Keep this in the room.")
      await expect(line(peer)).toHaveValue("Keep this in the room.")
      await member(page, "beacon", false)
      await expect(room(peer)).toHaveCount(0)
      const backup = button(peer, "Download draft")
      await expect(backup).toBeVisible()
      const file = peer.waitForEvent("download")
      await backup.click()
      const raw = await readFile(await (await file).path(), "utf8")
      expect(raw).toContain("Local work.")
      expect(raw).not.toContain("Keep this in the room.")
      expect(raw).not.toContain(scene.notes)
      expect((await read(page, 1)).scene.blocks[1].text).toBe(hello)
    } finally {
      await peer.close()
    }
  })
})

test.describe("input safeguards", () => {
  test.use({ pagedScript: script })
  test("composition and oversize text stay local, then a valid replacement is shared", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await open(page)
    await join(page)
    const sent: string[] = []
    page.on("request", (r) => {
      if (r.url().endsWith("/api/call")) {
        const body = r.postDataJSON()
        if (body.action === "writeTogether" && body.payload.op.edit) sent.push(body.payload.op.edit.text)
      }
    })
    const field = line(page)
    await field.focus()
    // Firefox's fill() opens and commits its own composition. Drive a single
    // uninterrupted composition with two candidate values in every engine.
    await field.evaluate(async (el: HTMLTextAreaElement) => {
      const update = (data: string) => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, data)
        el.dispatchEvent(
          new InputEvent("input", {
            inputType: "insertCompositionText",
            data,
            isComposing: true,
            bubbles: true,
          }),
        )
      }
      el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }))
      update("unconfirmed")
      window.dispatchEvent(new Event("online"))
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      )
    })
    await expect(field).toHaveValue("unconfirmed")
    expect(sent).toEqual([])
    await field.evaluate((el: HTMLTextAreaElement) => {
      const data = "明かりが見える"
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, data)
      el.dispatchEvent(
        new InputEvent("input", {
          inputType: "insertCompositionText",
          data,
          isComposing: true,
          bubbles: true,
        }),
      )
      el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data }))
    })
    await inSync(page)
    expect(sent).toEqual(["明かりが見える"])
    await field.fill("光".repeat(22000))
    await expect(room(page).getByRole("alert")).toContainText("64 KiB")
    await expect(button(room(page), "Use in script")).toBeDisabled()
    await field.fill("A light on the water.")
    await inSync(page)
    expect(sent).toEqual(["明かりが見える", "A light on the water."])
    await button(room(page), "Use in script").click()
    await expect(original(page)).toHaveValue("A light on the water.")
  })
})
