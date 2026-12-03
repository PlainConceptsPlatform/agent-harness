import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"

vi.mock("@opencode/plugin", () => ({ Plugin: { define: definition => definition } }))

import PcCommitCoauthor, { COAUTHORS_ENV, TRAILER, loadCoAuthors, parseCoAuthors, withTrailer } from "./pc-commit-coauthor.js"

const FLAG = `--trailer "${TRAILER}"`
const ADA = "Ada Lovelace <1+ada@users.noreply.github.com>"
const ADA_FLAG = `--trailer "Co-Authored-By: ${ADA}"`

async function loadHook(directory) {
  let hook
  await PcCommitCoauthor.setup({
    location: { directory },
    tool: { hook: (name, cb) => { if (name === "execute.before") hook = cb; return Promise.resolve({ dispose() {} }) } },
  })
  return hook
}

function tempProject(files = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pc-coauthor-project-"))
  fs.mkdirSync(path.join(root, ".opencode"))
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(root, ".opencode", name), JSON.stringify(content))
  }
  return root
}

describe("withTrailer", () => {
  it.each([
    ['git commit -m "feat: x"', `git commit ${FLAG} -m "feat: x"`],
    ["git commit", `git commit ${FLAG}`],
    ["git add a.js && git commit -m x", `git add a.js && git commit ${FLAG} -m x`],
    ["git add a.js; git commit -F msg.txt", `git add a.js; git commit ${FLAG} -F msg.txt`],
    ["git -C ../repo commit -m x", `git -C ../repo commit ${FLAG} -m x`],
    ['git -c user.name="A B" commit -m x', `git -c user.name="A B" commit ${FLAG} -m x`],
    ["git commit --amend --no-edit", `git commit ${FLAG} --amend --no-edit`],
    ["(cd sub && git commit -m x)", `(cd sub && git commit ${FLAG} -m x)`],
  ])("adds the trailer to %s", (command, expected) => {
    expect(withTrailer(command)).toBe(expected)
  })

  it.each([
    "git status",
    "git commit-tree HEAD^{tree} -m x",
    "git log --grep commit",
    'echo "git commit"',
    `git commit ${FLAG} -m x`,
    'git commit -m "x\n\nCo-Authored-By: opencode <noreply@opencode.ai>"',
  ])("leaves %s alone", command => {
    expect(withTrailer(command)).toBe(command)
  })

  it("adds it to every commit in a compound command", () => {
    expect(withTrailer("git commit -m a && git commit -m b")).toBe(`git commit ${FLAG} -m a && git commit ${FLAG} -m b`)
  })

  it("adds every co-author after the opencode trailer", () => {
    expect(withTrailer("git commit -m x", [ADA])).toBe(`git commit ${FLAG} ${ADA_FLAG} -m x`)
  })

  it("adds only the trailers the command does not already name", () => {
    expect(withTrailer(`git commit ${FLAG} -m x`, [ADA])).toBe(`git commit ${ADA_FLAG} ${FLAG} -m x`)
    expect(withTrailer(`git commit -m "x\n\nCo-authored-by: ${ADA.toUpperCase()}"`, [ADA]))
      .toBe(`git commit ${FLAG} -m "x\n\nCo-authored-by: ${ADA.toUpperCase()}"`)
  })

  it("produces a commit git actually signs with the trailer", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "pc-coauthor-"))
    try {
      const git = args => execFileSync("git", args, { cwd: repo, encoding: "utf-8" })
      git(["init", "-q"])
      git(["config", "user.email", "test@example.com"])
      git(["config", "user.name", "Test"])
      fs.writeFileSync(path.join(repo, "a.txt"), "a\n")
      git(["add", "a.txt"])
      execFileSync(withTrailer('git commit -q -m "feat: a"'), { cwd: repo, shell: true })

      expect(git(["log", "-1", "--format=%B"]).trim()).toBe(`feat: a\n\n${TRAILER}`)

      fs.writeFileSync(path.join(repo, "b.txt"), "b\n")
      git(["add", "b.txt"])
      execFileSync(withTrailer('git commit -q -m "feat: b"', [ADA]), { cwd: repo, shell: true })

      expect(git(["log", "-1", "--format=%B"]).trim()).toBe(`feat: b\n\n${TRAILER}\nCo-Authored-By: ${ADA}`)
    } finally {
      fs.rmSync(repo, { recursive: true, force: true })
    }
  })
})

describe("parseCoAuthors", () => {
  it("keeps well-formed entries, once per email", () => {
    expect(parseCoAuthors([` ${ADA} `, "ada again <1+ADA@users.noreply.github.com>", "Grace Hopper<grace@example.com>"]))
      .toEqual([ADA, "Grace Hopper <grace@example.com>"])
  })

  it.each([
    "",
    "ada",
    "<ada@example.com>",
    "Ada <not-an-email>",
    "Ada <a b@example.com>",
    'Ada" ; rm -rf / ; " <ada@example.com>',
    "$(whoami) <ada@example.com>",
    "`whoami` <ada@example.com>",
    "Ada\\ <ada@example.com>",
    "Ad\na <ada@example.com>",
    "opencode <noreply@opencode.ai>",
    42,
    null,
  ])("drops %j", value => {
    expect(parseCoAuthors([value])).toEqual([])
  })
})

describe("loadCoAuthors", () => {
  it("merges the env var with harness.json and harness.user.json", async () => {
    const root = tempProject({
      "harness.json": { commit: { coAuthors: ["Grace Hopper <grace@example.com>"] } },
      "harness.user.json": { commit: { coAuthors: [ADA, "Linus <linus@example.com>"] } },
    })
    try {
      const env = { [COAUTHORS_ENV]: `${ADA};Katherine Johnson <kj@example.com>\nnot valid` }

      expect(await loadCoAuthors(root, env)).toEqual([
        ADA,
        "Katherine Johnson <kj@example.com>",
        "Grace Hopper <grace@example.com>",
        "Linus <linus@example.com>",
      ])
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it("is empty with no env var and no config", async () => {
    const root = tempProject({ "harness.json": "not json" })
    try {
      expect(await loadCoAuthors(root, {})).toEqual([])
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe("execute.before hook", () => {
  it("rewrites the shell tool's command", async () => {
    const hook = await loadHook()
    const event = { tool: "shell", input: { command: "git commit -m x", workdir: "." } }

    await hook(event)

    expect(event.input).toEqual({ command: `git commit ${FLAG} -m x`, workdir: "." })
  })

  it("ignores other tools and malformed input", async () => {
    const hook = await loadHook()
    const edit = { tool: "edit", input: { command: "git commit -m x" } }
    const empty = { tool: "shell", input: undefined }

    await hook(edit)
    await hook(empty)

    expect(edit.input.command).toBe("git commit -m x")
    expect(empty.input).toBeUndefined()
  })

  it("names the configured co-authors on every commit", async () => {
    const root = tempProject({ "harness.user.json": { commit: { coAuthors: [ADA] } } })
    vi.stubEnv(COAUTHORS_ENV, "")
    try {
      const hook = await loadHook(root)
      const event = { tool: "shell", input: { command: "git commit -m x" } }

      await hook(event)

      expect(event.input.command).toBe(`git commit ${FLAG} ${ADA_FLAG} -m x`)
    } finally {
      vi.unstubAllEnvs()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
