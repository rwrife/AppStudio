import { execFile } from 'node:child_process'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { assertSafeArgs, resolveBinary } from './process'

/**
 * Git plumbing for isolating build agents in their own worktrees inside the generated project.
 * App Studio runs these commands itself (never model output). It never writes Git configuration, adds
 * remotes or pushes. Its own snapshot commits are authored as "App Studio" through per-process environment
 * variables, so the user's identity and the project's config are left untouched.
 */

export const worktreeFolder = '.worktrees'
const identity = { GIT_AUTHOR_NAME: 'App Studio', GIT_AUTHOR_EMAIL: 'app-studio@localhost', GIT_COMMITTER_NAME: 'App Studio', GIT_COMMITTER_EMAIL: 'app-studio@localhost' }
const taskBranch = /^[a-zA-Z0-9_-]{1,80}$/

export interface GitResult { code: number; stdout: string; stderr: string }

export function gitBinary() {
  return resolveBinary('git')
}

export function git(cwd: string, args: string[], stdin = ''): Promise<GitResult> {
  assertSafeArgs(args)
  const binary = gitBinary()
  if (!binary) return Promise.reject(new Error('Git is not installed or not on PATH.'))
  return new Promise((resolve, reject) => {
    const child = execFile(binary, args, {
      cwd, windowsHide: true, maxBuffer: 8_000_000, timeout: 120_000,
      env: { ...process.env, ...identity, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no' }
    }, (error, stdout, stderr) => {
      // A non-zero exit carries a numeric code; anything else (missing binary, timeout) is a real error.
      const exit = (error as { code?: unknown } | null)?.code
      if (error && typeof exit !== 'number') return reject(error)
      resolve({ code: error ? exit as number : 0, stdout: String(stdout), stderr: String(stderr) })
    })
    child.stdin?.end(stdin)
  })
}

async function must(cwd: string, args: string[], stdin = '') {
  const result = await git(cwd, args, stdin)
  if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${(result.stderr || result.stdout).trim().slice(0, 2000)}`)
  return result.stdout.trim()
}

/** True when `dir` is the top level of its own repository (not merely inside a parent repository). */
export async function isOwnRepository(dir: string) {
  const result = await git(dir, ['rev-parse', '--show-toplevel'])
  if (result.code !== 0) return false
  const norm = async (path: string) => (await realpath(path)).replace(/\\/g, '/').replace(/\/$/, '').toLowerCase()
  return (await norm(result.stdout.trim())) === (await norm(dir))
}

/** Folders App Studio keeps out of its snapshot commits: agent worktrees and installed dependencies. */
export const ignoredFolders = [worktreeFolder, 'node_modules']

/** Makes sure agent worktrees and installed dependencies are ignored, preserving every existing rule. */
export async function ignoreWorktrees(dir: string) {
  const file = join(dir, '.gitignore')
  let current = ''
  try { current = await readFile(file, 'utf8') } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  const lines = current.split(/\r?\n/).map(line => line.trim())
  const missing = ignoredFolders.filter(folder => ![folder, `${folder}/`, `/${folder}`, `/${folder}/`].some(rule => lines.includes(rule)))
  if (!missing.length) return
  await writeFile(file, `${current}${current && !current.endsWith('\n') ? '\n' : ''}${missing.map(folder => `${folder}/\n`).join('')}`)
}

/** Commits everything in `dir` as an App Studio snapshot. Returns the resulting HEAD, or the unchanged HEAD when there was nothing to commit. */
export async function snapshot(dir: string, message: string) {
  await must(dir, ['add', '--all'])
  const staged = await git(dir, ['diff', '--cached', '--quiet'])
  const hasHead = (await git(dir, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0
  if (staged.code !== 0 || !hasHead) await must(dir, ['commit', '--allow-empty', '--no-verify', '--file=-'], message)
  return must(dir, ['rev-parse', 'HEAD'])
}

/**
 * Prepares the output project as the baseline for agent worktrees: initialises its own repository if it has none,
 * ignores the worktree folder and commits the current files. Returns the baseline commit.
 */
export async function prepareBaseline(dir: string) {
  if (!await isOwnRepository(dir)) await must(dir, ['init', '--quiet'])
  return commitProject(dir, 'App Studio baseline')
}

/**
 * Commits the project's main folder. Agents (including the foundation agent) may rewrite .gitignore, so the
 * ignore rules are restored first: otherwise live worktrees would be committed as embedded repositories.
 */
export async function commitProject(dir: string, message: string) {
  await ignoreWorktrees(dir)
  return snapshot(dir, message)
}

export function branchFor(taskId: string) {
  if (!taskBranch.test(taskId)) throw new Error(`Invalid task id for a branch: ${taskId}`)
  return `app-studio/${taskId}`
}

/** Creates (or recreates) the task's worktree on a fresh branch from `base`. Returns its absolute path. */
export async function addTaskWorktree(dir: string, taskId: string, base: string) {
  const branch = branchFor(taskId)
  const path = join(dir, worktreeFolder, taskId)
  await removeTaskWorktree(dir, taskId)
  await mkdir(join(dir, worktreeFolder), { recursive: true })
  await must(dir, ['worktree', 'add', '--quiet', '-B', branch, `${worktreeFolder}/${taskId}`, base])
  return path
}

export async function removeTaskWorktree(dir: string, taskId: string) {
  branchFor(taskId)
  await git(dir, ['worktree', 'remove', '--force', `${worktreeFolder}/${taskId}`])
  await git(dir, ['worktree', 'prune'])
}

export interface MergeOutcome { merged: string[]; conflicts: { branch: string; files: string[] }[] }

/**
 * Merges task branches into the current branch one at a time. A conflicting merge is aborted and reported with
 * its conflicting files instead of being committed, so no branch silently overwrites another.
 */
export async function mergeBranches(dir: string, branches: string[]): Promise<MergeOutcome> {
  const outcome: MergeOutcome = { merged: [], conflicts: [] }
  for (const branch of branches) {
    const result = await git(dir, ['merge', '--no-ff', '--no-edit', '--no-verify', branch])
    if (result.code === 0) { outcome.merged.push(branch); continue }
    const files = (await git(dir, ['diff', '--name-only', '--diff-filter=U'])).stdout.split(/\r?\n/).filter(Boolean)
    await git(dir, ['merge', '--abort'])
    if (!files.length) throw new Error(`git merge ${branch} failed: ${(result.stderr || result.stdout).trim().slice(0, 2000)}`)
    outcome.conflicts.push({ branch, files })
  }
  return outcome
}
