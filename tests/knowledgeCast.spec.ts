import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { example } from "../src/example"
import type { Project } from "../src/model"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1510, height: 950 },
})

async function request(page: Page, action: "save" | "get", payload: object): Promise<Project> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

async function cast(page: Page) {
  const original = await request(page, "save", { project: example() })
  await button(page, "Refresh projects").click()
  await button(page, original.title).click()
  await page.getByRole("tab", { name: "Characters", exact: true }).click()
  const select = (name: string) => button(page.locator(".cast-roster"), name).click()
  const read = () => request(page, "get", { id: original.id })
  return { original, select, read }
}

test("the cast shortcut filters facts by the selected character and starting holders reopen their sheet", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, select, read } = await cast(page)
  await expect(page.locator(".cast-roster")).toBeVisible()
  await page.setViewportSize({ width: 390, height: 800 })
  await select("Ida Finch")
  await button(page.locator(".cast-header"), "Character knowledge").click()
  const desk = page.getByRole("region", { name: "Knowledge" })
  await expect(desk.getByRole("combobox", { name: "Character" })).toHaveValue("Ida Finch")
  const facts = desk.getByRole("complementary", { name: "Facts" })
  await expect(facts).toContainText("Mara’s name is on the manifest")
  await expect(facts).toContainText("The call comes every year")
  await expect(facts).not.toContainText("The caller remembers the bus fare")
  await button(desk.locator(".kn-holders").first(), "Ida Finch").click()
  await expect(page.locator(".cast-header").getByRole("textbox", { name: "Name" })).toHaveValue("Ida Finch")
  expect(await read()).toEqual(original)
})

test("cast deletion removes initial, sender and recipient references and one undo restores the saved facts", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { original, select, read } = await cast(page)
  for (const [name, id, count] of [
    ["Ida Finch", "ida", 3],
    ["Mara Vale", "mara", 8],
  ] as const) {
    await select(name)
    const title = "Delete · " + name
    const remove = button(page.locator(".cast-header"), title)
    const dialog = page.getByRole("dialog", { name: title })
    await remove.click()
    await expect(dialog).toContainText(
      "Deleting the character also removes these knowledge events and starting assignments. (" + count + ")",
    )
    await button(dialog, "Cancel").click()
    await expect(dialog).toHaveCount(0)
    await expect(remove).toBeVisible()
    await remove.click()
    await button(dialog, "Delete").click()
    await expect(dialog).toHaveCount(0)
    await page.keyboard.press("Control+s")
    const expected = original.facts!.map((fact) => ({
      ...fact,
      initial: fact.initial.filter((holder) => holder !== id),
      events: fact.events.filter((event) => event.characterId !== id && event.recipientId !== id),
    }))
    await expect.poll(async () => (await read()).facts).toEqual(expected)
    expect((await read()).characters.map((c) => c.id)).not.toContain(id)
    await page.keyboard.press("Control+z")
    await page.keyboard.press("Control+s")
    await expect.poll(async () => (await read()).facts).toEqual(original.facts)
    const restored = await read()
    expect(restored.characters).toEqual(original.characters)
    expect(restored.scenes).toEqual(original.scenes)
  }
})
