// pc-commit-coauthor: every commit an OpenCode agent makes names OpenCode as a
// co-author, so agent work stays identifiable in history and in the metrics
// built from it. The people the work is for can be named too, so they share the
// credit: `PC_COMMIT_COAUTHORS` (set by a CI workflow from the issue it works on)
// and `commit.coAuthors` in `.opencode/harness.json` / `harness.user.json`.
//
// The rule is enforced, not requested. `tool.execute.before` rewrites the shell
// tool's command before it runs (and before the permission check sees it):
// each `git commit` gains a `--trailer`, which git folds into the message
// however it was written (`-m`, `-F`, an editor, `--amend`). It fails open: a
// bug here leaves the command as the agent wrote it.

import fs from "node:fs/promises"
import path from "node:path"
import { Plugin } from "@opencode/plugin"

export const TRAILER = "Co-Authored-By: opencode <noreply@opencode.ai>"
export const COAUTHORS_ENV = "PC_COMMIT_COAUTHORS"

const SHELL_TOOL = "shell"

// `git commit` at the start of the command or of any segment, after git's own
// `-C <path>` / `-c <key=value>` options. `commit-tree` and `commit-graph` are
// other commands and do not match.
const GIT_COMMIT = /(^|[;&|\n({`])(\s*git(?:\s+-[Cc]\s+(?:"[^"]*"|'[^']*'|[^\s"']+)+)*\s+commit)(?![\w-])/g

// `Name <email>`. The value lands inside a double-quoted shell argument, and the
// env var can be built from issue data, so anything the shell would expand
// inside double quotes ($ ` \ ") is refused rather than escaped.
const COAUTHOR = /^([^<>"`$\\\p{Cc}]+?)\s*<([^<>"`$\\\s@]+@[^<>"`$\\\s@]+)>$/u

const emailOf = trailer => trailer.slice(trailer.lastIndexOf("<") + 1, -1).toLowerCase()

export function parseCoAuthors(values) {
  const seen = new Set(["noreply@opencode.ai"])
  const coAuthors = []
  for (const value of values) {
    const match = typeof value === "string" ? COAUTHOR.exec(value.trim()) : null
    if (!match) continue
    const email = match[2].toLowerCase()
    if (seen.has(email)) continue
    seen.add(email)
    coAuthors.push(`${match[1].trim()} <${match[2]}>`)
  }
  return coAuthors
}

export function withTrailer(command, coAuthors = []) {
  if (typeof command !== "string") return command
  const lower = command.toLowerCase()
  const trailers = [TRAILER, ...coAuthors.map(coAuthor => `Co-Authored-By: ${coAuthor}`)]
    .filter(trailer => !lower.includes(emailOf(trailer)))
  if (trailers.length === 0) return command
  const flags = trailers.map(trailer => `--trailer "${trailer}"`).join(" ")
  return command.replace(GIT_COMMIT, (_, before, commit) => `${before}${commit} ${flags}`)
}

async function configuredCoAuthors(root) {
  const lists = await Promise.all(["harness.json", "harness.user.json"].map(async file => {
    try {
      const value = JSON.parse(await fs.readFile(path.join(root, ".opencode", file), "utf-8"))?.commit?.coAuthors
      return Array.isArray(value) ? value : []
    } catch {
      return []
    }
  }))
  return lists.flat()
}

export async function loadCoAuthors(root, env = process.env) {
  const fromEnv = (env[COAUTHORS_ENV] ?? "").split(/[;\n]/)
  return parseCoAuthors([...fromEnv, ...(await configuredCoAuthors(root))])
}

export default Plugin.define({
  id: "pc.commit-coauthor",
  async setup(ctx) {
    let coAuthors = []
    try {
      coAuthors = await loadCoAuthors(ctx.location?.directory || process.cwd())
    } catch (error) {
      console.error(`[harness] commit co-authors could not be read: ${error?.message}`)
    }
    await ctx.tool.hook("execute.before", event => {
      try {
        if (event.tool !== SHELL_TOOL) return
        const command = event.input?.command
        const next = withTrailer(command, coAuthors)
        if (next !== command) event.input = { ...event.input, command: next }
      } catch (error) {
        console.error(`[harness] commit co-author hook failed open: ${error?.message}`)
      }
    })
  },
})
