import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { example } from "../src/example"
import type { Project } from "../src/model"
import { readFile } from "node:fs/promises"
import { growCastProject } from "./castGrowth"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1480, height: 940 },
})
async function request<T = Project>(page: Page, action: string, payload: object): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}
async function shot(page: Page, name: string) {
  if (!process.env.PLOTEMA_PAGE_SHOTS) return
  await page.mouse.move(1, 1)
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: process.env.PLOTEMA_PAGE_SHOTS + "/" + name + ".png",
    animations: "disabled",
  })
}

const menuItem = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true })
async function read(page: Page, title: string, paged: boolean) {
  await button(page, "Refresh projects").click()
  await button(page, title).click()
  if (paged) await button(page.locator(".pg-head"), "Structure").click()
  else await page.locator(".workbench-bar").getByRole("tab", { name: "Structure", exact: true }).click()
  await button(page.locator(".structure-sheet"), "The lost ferry").click()
  await button(page.locator(".structure-info"), "Read").click()
  await expect(page.getByRole("dialog").last().locator(".read-chapter").first()).toContainText(
    "The bus fare home",
  )
}

async function outputs(page: Page, paged: boolean, browserName: string) {
  const reader = paged ? page.getByRole("dialog").last() : page.locator(".readthrough")
  async function choose(label: string) {
    await button(reader, "Export").click()
    await menuItem(page, label).click()
  }
  async function capture(action: () => Promise<void>) {
    const waiting = page.waitForEvent("download")
    await action()
    const file = await waiting
    return { name: file.suggestedFilename(), content: await readFile(await file.path()) }
  }
  const fountain = await capture(() => choose("Fountain (.fountain)"))
  const fdx = await capture(() => choose("Final Draft (.fdx)"))
  for (const copy of [fountain, fdx]) {
    const text = copy.content.toString()
    expect(copy.name).toContain("02–03")
    expect(text).toContain("The bus fare home")
    expect(text).toContain("OMITTED")
    expect(text).toContain("42B")
    expect(text).not.toMatch(
      /PRIVATE|Fog swallows|DO NOT GUIDE THEM IN|A key scrapes|Thirty-One Names|ARCHIVE/,
    )
  }
  await choose("Export subtitles")
  const form = page.getByRole("dialog", { name: "Export subtitles", exact: true })
  if (paged) await expect(form.getByText("02–03 · The Call / The lost ferry")).toBeVisible()
  await form.getByRole("button", { name: /File format/ }).click()
  await page.getByRole("option", { name: "SubRip (.srt)" }).click()
  const srt = await capture(() => button(form, "Export").click())
  expect(srt.content.toString()).toContain("The bus fare home")
  expect(srt.content.toString()).not.toMatch(/PRIVATE|Meridian|DO NOT GUIDE THEM IN/)
  await choose("PDF (.pdf)")
  const proof = page.locator(".proof")
  await expect(proof.locator(".proof-scenes")).toContainText("A Familiar Voice")
  await expect(proof.locator(".proof-scenes")).not.toContainText("The Night Watch")
  if (paged) {
    const path = proof.getByText("The Call / The lost ferry", { exact: true })
    await expect(path).toBeVisible()
    await expect(proof.getByText("02–03", { exact: true })).toBeVisible()
    const inset = await path.evaluate((element) => {
      const rail = element.closest(".proof-rail")!.getBoundingClientRect()
      const label = element.getBoundingClientRect()
      return Math.min(label.left - rail.left, rail.right - label.right)
    })
    expect(inset).toBeGreaterThanOrEqual(12)
    await expect(proof.getByRole("combobox", { name: "To scene" })).toHaveCount(0)
    await shot(page, "scope-" + browserName)
  }
  const pdf = await capture(() => button(proof, "Save PDF").click())
  expect(pdf.content.subarray(0, 8).toString()).toBe("%PDF-1.7")
  await button(proof, "Back").click()
  await expect(button(reader, "Export")).toBeVisible()
  return { fountain, fdx, srt: srt.content, pdf: pdf.content }
}

test("deliver the same nested group from Full and Paged without exporting a neighbor or an omitted scene", async ({
  page,
  signIn,
  browserName,
}) => {
  test.setTimeout(110000)
  await signIn(page, "editor")
  const errors: string[] = []
  page.on("pageerror", (e) => errors.push(e.message))
  const p = example()
  p.titlePage = { authors: "River Collective", contact: "PRIVATE CONTACT" }
  p.scenes[1].notes = "PRIVATE DIRECTION"
  p.scenes[1].synopsis = "PRIVATE SYNOPSIS"
  p.scenes[1].choices[0].label = "PRIVATE BRANCH"
  p.scenes[2].omitted = true
  p.scenes[2].productionNumber = "42B"
  for (const scene of p.scenes) for (const b of scene.blocks) b.timing = { durationMs: 1000 }
  const saved = await request(page, "save", { project: p })
  const { id, title } = saved
  await read(page, title, false)
  const original = await outputs(page, false, browserName)
  await page.reload()
  const notes = growCastProject(saved)
  await request(page, "expandScript", { id, revision: 1, project: saved })
  await page.reload()
  const calls: string[] = []
  const copies: object[] = []
  page.on("request", (r) => {
    if (!r.url().endsWith("/api/call") || r.method() !== "POST") return
    const { action, payload } = r.postDataJSON()
    calls.push(action)
    if (action === "scriptReadingCopy") copies.push(payload)
  })
  await read(page, title, true)
  const modal = page.getByRole("dialog").last()
  await button(modal, "Next scene").click()
  await expect(modal.locator(".read-chapter")).toContainText("OMITTED")
  await shot(page, "reader-" + browserName)
  const after = await outputs(page, true, browserName)
  expect(after.fountain).toEqual(original.fountain)
  expect(after.fdx).toEqual(original.fdx)
  expect(after.srt.equals(original.srt)).toBe(true)
  expect(after.pdf.equals(original.pdf)).toBe(true)
  await expect(modal.locator(".read-chapter")).toContainText("OMITTED")
  expect(copies).toEqual(["fountain", "fdx"].map((format) => ({ id, revision: 2, start: 1, end: 3, format })))
  for (const action of ["get", "export", "compactScript", "screenplayPdf", "paginate"])
    expect(calls).not.toContain(action)

  const downloads: string[] = []
  page.on("download", (file) => downloads.push(file.suggestedFilename()))
  await request(page, "saveScriptCards", { id, revision: 2, notes })
  await button(modal, "Export").click()
  await menuItem(page, "Final Draft (.fdx)").click()
  await expect(modal.getByRole("alert")).toBeVisible()
  expect(downloads).toEqual([])
  const full = await request(page, "compactScript", { id, revision: 3 })
  expect(full.id).toBe(id)
  expect(full.scenes.slice(0, p.scenes.length)).toEqual(saved.scenes.slice(0, p.scenes.length))
  expect(full.outline).toEqual(saved.outline)
  expect(errors).toEqual([])
})
