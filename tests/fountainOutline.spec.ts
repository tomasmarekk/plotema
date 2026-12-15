import { expect, type Page } from "@playwright/test"
import type { Project, Summary } from "../src/model"
import { button, test, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 960 },
})

const fountain = `EXT. MARKET - EVENING

= A storm empties the square.

The last stall folds.

# The night shift

= A missing ticket delays the last ferry.

EXT. PIER - NIGHT

The queue stretches past the gate.

## Lost property

= The clerk retraces the passenger's steps.

INT. BOOTH - NIGHT

= A clue appears in the ledger.

The clerk checks the book.

INT. STORE ROOM - NIGHT

An envelope lies under the till.

# The crossing

= The boat gets under way.

EXT. RIVER - DAWN

The skyline recedes.
`

async function read<T>(page: Page, action: "list" | "get", payload = {}): Promise<T> {
  const { origin } = new URL(page.url())
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username: users.editor.username, action, payload },
  })
  expect(response.status(), action).toBe(200)
  return response.json()
}

test("import nested Fountain sections and edit across the parent group without crossing its boundaries", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await button(page, "Import").click()
  const dialog = page.getByRole("dialog")
  await dialog.locator("input[type=file]").setInputFiles({
    name: "Last ferry.fountain",
    mimeType: "text/plain",
    buffer: Buffer.from(fountain),
  })
  await button(dialog, "Import").click()
  const script = page.locator(".script-pane")
  const active = script.locator(".manuscript")
  await expect(active.locator(".slug")).toHaveValue("EXT. MARKET - EVENING")

  const [project] = await read<Summary[]>(page, "list")
  const get = () => read<Project>(page, "get", { id: project.id })
  const original = await get()
  expect(original.scenes).toHaveLength(5)
  const [market, pier, booth, store, river] = original.scenes
  const scene = ({ id }: { id: string }) => ({ type: "scene", id })
  expect(original.outline).toMatchObject([
    scene(market),
    {
      type: "group",
      title: "The night shift",
      summary: "A missing ticket delays the last ferry.",
      children: [
        scene(pier),
        {
          type: "group",
          title: "Lost property",
          summary: "The clerk retraces the passenger's steps.",
          children: [scene(booth), scene(store)],
        },
      ],
    },
    { type: "group", title: "The crossing", summary: "The boat gets under way.", children: [scene(river)] },
  ])
  expect(original.scenes.map((s) => s.synopsis)).toEqual([
    "A storm empties the square.",
    "",
    "A clue appears in the ledger.",
    "",
    "",
  ])

  await page.locator(".scene-link").filter({ hasText: "INT. BOOTH - NIGHT" }).click()
  await expect(active).toHaveAttribute("data-scene", booth.id)
  await button(script, "Script view").click()
  await page.getByRole("menuitem", { name: "Top-level group", exact: true }).click()
  const bar = script.locator(".flow-bar")
  const previous = button(bar, "Previous scene")
  const next = button(bar, "Next scene")
  await expect(bar.locator(".flow-section")).toHaveText("The night shift")
  await expect(bar.locator(".flow-index")).toHaveText("2 / 3")
  await expect(script.locator('[data-scene="' + market.id + '"]')).toHaveCount(0)
  await expect(script.locator('[data-scene="' + river.id + '"]')).toHaveCount(0)
  await previous.click()
  await expect(active).toHaveAttribute("data-scene", pier.id)
  await expect(previous).toBeDisabled()
  await next.click()
  await expect(active).toHaveAttribute("data-scene", booth.id)
  await next.click()
  await expect(active).toHaveAttribute("data-scene", store.id)
  await expect(next).toBeDisabled()

  const line = script.locator("#b-" + booth.blocks[0].id)
  await expect(line).toHaveValue("The clerk checks the book.")
  await line.click()
  await expect(line).toBeFocused()
  await expect(active).toHaveAttribute("data-scene", booth.id)
  await page.keyboard.press("Control+End")
  await page.keyboard.insertText(" One name is missing.")
  await page.keyboard.press("Control+s")
  await expect
    .poll(async () => (await get()).scenes[2].blocks[0].text)
    .toBe("The clerk checks the book. One name is missing.")
  const saved = await get()
  expect(saved.outline).toEqual(original.outline)
  expect(saved.scenes[2].synopsis).toBe(booth.synopsis)
  expect(saved.scenes[3].blocks).toEqual(store.blocks)
})
