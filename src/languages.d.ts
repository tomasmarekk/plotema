declare module "virtual:plotema-languages" {
  type Catalog = typeof import("./messages.json")
  type Pack = {
    [Group in Exclude<keyof Catalog, "languages">]: Record<keyof Catalog[Group], string>
  }
  export const languages: Record<string, string>
  export const english: Pack
  export const loaders: Record<string, () => Promise<Pack>>
}
