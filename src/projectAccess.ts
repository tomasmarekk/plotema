import type { TeamUser } from "./api"
import type { Project, Summary } from "./model"

export type Access = "owner" | "editor" | "reviewer"
export type AccessCheck = (next: Access | null) => void
export type Entry = Summary & { access: Access }
export type Opened = { project: Project; access: Access }
type Grant = Exclude<Access, "owner">
type Member = { username: string; access: Grant }
export type Policy = { version: number; owner: string | null; accounts: TeamUser[]; members: Member[] }
export type Person = {
  username: string
  displayName: string
  role?: TeamUser["role"]
  access?: Access
  invalid: boolean
}
export const roleKey = {
  owner: "accessOwner",
  editor: "teamEditor",
  reviewer: "teamRole",
  admin: "teamAdmin",
} as const

export function roster(policy: Policy): Person[] {
  // Retain grants to removed identities so the owner can explicitly remove them.
  const grants = new Map<string, Access>(policy.members.map((m) => [m.username, m.access]))
  if (policy.owner) grants.set(policy.owner, "owner")
  const users: Person[] = policy.accounts.map((user) => {
    const access = grants.get(user.username)
    grants.delete(user.username)
    const invalid =
      !!access &&
      ((user.role === "reviewer" && access !== "reviewer") || (user.role === "admin" && access !== "owner"))
    return { ...user, access, invalid }
  })
  for (const [username, access] of grants)
    users.push({ username, displayName: username, access, invalid: true })
  const rank = (u: Person) =>
    u.invalid ? 0 : u.access === "owner" ? 1 : u.access ? 2 : u.role === "admin" ? 3 : 4
  return users.sort(
    (a, b) =>
      rank(a) - rank(b) || a.displayName.localeCompare(b.displayName) || a.username.localeCompare(b.username),
  )
}
export function findPeople(people: Person[], query: string) {
  const parts = query.trim().toLowerCase().split(/\s+/)
  return people.filter((u) =>
    parts.every((p) => (u.displayName + " @" + u.username).toLowerCase().includes(p)),
  )
}
export function grant(policy: Policy, username: string, level: Grant | null = "reviewer"): Policy {
  if (username === policy.owner) return policy
  const user = policy.accounts.find((u) => u.username === username)
  if (level && (!user || user.role === "admin" || (level === "editor" && user.role !== "editor")))
    return policy
  const members = policy.members.filter((m) => m.username !== username)
  if (level) members.push({ username, access: level })
  return { ...policy, members }
}

export function transfer(policy: Policy, owner: string | null): Policy {
  if (
    owner === policy.owner ||
    (owner !== null && !policy.accounts.some((u) => u.username === owner && u.role !== "reviewer"))
  )
    return policy
  const next = { ...policy, owner, members: policy.members.filter((m) => m.username !== owner) }
  // Preserve the former owner's ability to work, within their current account role.
  const former = policy.accounts.find((u) => u.username === policy.owner)
  return former && former.role !== "admin" ? grant(next, former.username, former.role) : next
}

export function updatedAccess(id: string, policy: Policy) {
  const { version, owner, members } = policy
  return { id, version, owner, members: [...members].sort((a, b) => a.username.localeCompare(b.username)) }
}

export function accessFor(policy: Policy, user: TeamUser): Access | null {
  if (user.role === "admin") return "owner"
  const level =
    policy.owner === user.username
      ? "owner"
      : policy.members.find((m) => m.username === user.username)?.access
  if (!level) return null
  return user.role === "reviewer" ? "reviewer" : level
}
