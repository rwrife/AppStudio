import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { abortMerge, addTaskWorktree, branchFor, diffCommits, finishMerge, git, headCommit, ignoreWorktrees, isOwnRepository, mergeBranches, prepareBaseline, removeTaskWorktree, snapshot, startMerge } from '../src/main/git'

async function project() {
  const dir = await mkdtemp(join(tmpdir(), 'app-studio-git-'))
  await writeFile(join(dir, 'shared.ts'), 'export const items = []\n')
  return dir
}
const log = async (dir: string) => (await git(dir, ['log', '--pretty=short'])).stdout.split('\n').filter(line => /^(Author:| {4})/.test(line)).map(line => line.trim())
// Git may convert line endings on checkout (core.autocrlf), which App Studio leaves to the user's configuration.
const text = async (path: string) => (await readFile(path, 'utf8')).replace(/\r\n/g, '\n')

test('the baseline initialises its own repository, ignores worktrees and never writes Git config', async () => {
  const dir = await project()
  try {
    await mkdir(join(dir, 'nested'))
    assert.equal(await isOwnRepository(dir), false)
    await writeFile(join(dir, '.gitignore'), 'node_modules/')
    const base = await prepareBaseline(dir)
    assert.match(base, /^[0-9a-f]{40}$/)
    assert.equal(await isOwnRepository(dir), true)
    assert.equal(await isOwnRepository(join(dir, 'nested')), false, 'a subfolder is inside, not the top of, a repository')
    assert.equal(await readFile(join(dir, '.gitignore'), 'utf8'), 'node_modules/\n.worktrees/\n', 'existing ignore rules are preserved')
    await ignoreWorktrees(dir)
    assert.equal(await readFile(join(dir, '.gitignore'), 'utf8'), 'node_modules/\n.worktrees/\n', 'not added twice')
    assert.deepEqual(await log(dir), ['Author: App Studio <app-studio@localhost>', 'App Studio baseline'])
    const config = await readFile(join(dir, '.git', 'config'), 'utf8')
    assert.doesNotMatch(config, /\[user\]|\[remote/)
    assert.equal(await prepareBaseline(dir), base, 'nothing new to commit keeps the same baseline')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('agents in separate worktrees merge cleanly or report conflicting files without clobbering', async () => {
  const dir = await project()
  try {
    const base = await prepareBaseline(dir)
    const a = await addTaskWorktree(dir, 'agent-a', base)
    const b = await addTaskWorktree(dir, 'agent-b', base)
    const c = await addTaskWorktree(dir, 'agent-c', base)
    await writeFile(join(a, 'a.ts'), 'export const a = 1\n')
    await writeFile(join(b, 'shared.ts'), 'export const items = ["from b"]\n')
    await writeFile(join(c, 'shared.ts'), 'export const items = ["from c"]\n')
    for (const [path, id] of [[a, 'agent-a'], [b, 'agent-b'], [c, 'agent-c']]) await snapshot(path, `Task ${id}`)
    assert.equal(await text(join(dir, 'shared.ts')), 'export const items = []\n', 'agents do not touch the main checkout')

    const outcome = await mergeBranches(dir, ['agent-a', 'agent-b', 'agent-c'].map(branchFor))
    assert.deepEqual(outcome.merged, ['app-studio/agent-a', 'app-studio/agent-b'])
    assert.deepEqual(outcome.conflicts, [{ branch: 'app-studio/agent-c', files: ['shared.ts'] }])
    assert.equal(await text(join(dir, 'shared.ts')), 'export const items = ["from b"]\n', 'the conflicting branch did not overwrite b')
    assert.equal((await git(dir, ['status', '--porcelain'])).stdout.trim(), '', 'an aborted merge leaves a clean checkout')

    // A dependant branches from the merged result and sees its dependencies' work.
    const head = (await git(dir, ['rev-parse', 'HEAD'])).stdout.trim()
    const d = await addTaskWorktree(dir, 'agent-d', head)
    assert.equal(await text(join(d, 'a.ts')), 'export const a = 1\n')
    await removeTaskWorktree(dir, 'agent-d')
    assert.doesNotMatch((await git(dir, ['worktree', 'list'])).stdout, /agent-d/)
    // Recreating a task's worktree (a retry) starts again from the given base.
    const again = await addTaskWorktree(dir, 'agent-c', head)
    assert.equal(await text(join(again, 'shared.ts')), 'export const items = ["from b"]\n')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a clash can be resolved in the task worktree, and markers left behind are never committed', async () => {
  const dir = await project()
  try {
    const base = await prepareBaseline(dir)
    const b = await addTaskWorktree(dir, 'agent-b', base)
    const c = await addTaskWorktree(dir, 'agent-c', base)
    await writeFile(join(b, 'shared.ts'), 'export const items = ["from b"]\n')
    await writeFile(join(c, 'shared.ts'), 'export const items = ["from c"]\n')
    await snapshot(b, 'Task b'); const own = await snapshot(c, 'Task c')
    await mergeBranches(dir, [branchFor('agent-b')])
    const head = (await git(dir, ['rev-parse', 'HEAD'])).stdout.trim()

    // Unresolved: markers stay, nothing is committed, and aborting restores the agent's own commit.
    assert.deepEqual(await startMerge(c, head), ['shared.ts'])
    assert.match(await text(join(c, 'shared.ts')), /^<{7} /m)
    assert.deepEqual(await finishMerge(c, ['shared.ts']), ['shared.ts'])
    await abortMerge(c)
    assert.equal((await git(c, ['rev-parse', 'HEAD'])).stdout.trim(), own)
    assert.equal(await text(join(c, 'shared.ts')), 'export const items = ["from c"]\n')

    // Resolved: the merge is committed on the task branch, which then merges back cleanly.
    await startMerge(c, head)
    await writeFile(join(c, 'shared.ts'), 'export const items = ["from b", "from c"]\n')
    assert.deepEqual(await finishMerge(c, ['shared.ts']), [])
    assert.equal((await git(c, ['status', '--porcelain'])).stdout.trim(), '')
    assert.deepEqual(await mergeBranches(dir, [branchFor('agent-c')]), { merged: ['app-studio/agent-c'], conflicts: [] })
    assert.equal(await text(join(dir, 'shared.ts')), 'export const items = ["from b", "from c"]\n')
    assert.deepEqual([...new Set((await log(dir)).filter(line => line.startsWith('Author:')))], ['Author: App Studio <app-studio@localhost>'])

    // A clean merge needs no agent: it is committed straight away.
    const d = await addTaskWorktree(dir, 'agent-d', base)
    await writeFile(join(d, 'd.ts'), 'export const d = 1\n'); await snapshot(d, 'Task d')
    assert.deepEqual(await startMerge(d, (await git(dir, ['rev-parse', 'HEAD'])).stdout.trim()), [])
    assert.equal(await text(join(d, 'shared.ts')), 'export const items = ["from b", "from c"]\n')
    assert.deepEqual(await finishMerge(d, []), [], 'no merge in progress: nothing to commit, no error')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a task diff lists every changed file with line counts and refuses anything but commits and task branches', async () => {
  const dir = await project()
  try {
    await writeFile(join(dir, 'gone.ts'), 'export const gone = 1\n')
    const base = await prepareBaseline(dir)
    const work = await addTaskWorktree(dir, 'agent-diff', base)
    await writeFile(join(work, 'shared.ts'), 'export const items = [1]\nexport const more = 2\n')
    await writeFile(join(work, 'new file.ts'), 'export const fresh = true\n')
    await writeFile(join(work, 'logo.bin'), Buffer.from([0, 1, 2, 0, 255]))
    await rm(join(work, 'gone.ts'))
    await snapshot(work, 'Task diff')

    const branch = await diffCommits(dir, base, branchFor('agent-diff'))
    assert.deepEqual(branch.files.sort((a, b) => a.path.localeCompare(b.path)), [
      { path: 'gone.ts', status: 'D', additions: 0, deletions: 1 },
      { path: 'logo.bin', status: 'A' },
      { path: 'new file.ts', status: 'A', additions: 1, deletions: 0 },
      { path: 'shared.ts', status: 'M', additions: 2, deletions: 1 }
    ])
    assert.match(branch.patch, /^\+export const more = 2$/m)
    assert.equal(branch.truncated, false)
    assert.equal((await diffCommits(dir, base, branchFor('agent-diff'), 40)).patch.length, 40)
    assert.equal((await diffCommits(dir, base, branchFor('agent-diff'), 40)).truncated, true)

    // After the merge, the merge commit against its first parent is exactly the task's work.
    await mergeBranches(dir, [branchFor('agent-diff')])
    const merged = await diffCommits(dir, await headCommit(dir, true), await headCommit(dir))
    assert.deepEqual(merged.files.map(file => file.path).sort(), ['gone.ts', 'logo.bin', 'new file.ts', 'shared.ts'])
    assert.deepEqual((await diffCommits(dir, base, base)).files, [])

    for (const ref of ['--output=x', 'HEAD~1', 'main', 'app-studio/../x', `${base}..HEAD`])
      await assert.rejects(diffCommits(dir, base, ref), /Invalid commit for a diff/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('task branch names only come from safe task ids', () => {
  assert.equal(branchFor('agent-x1'), 'app-studio/agent-x1')
  assert.throws(() => branchFor('../main'), /Invalid task id/)
  assert.throws(() => branchFor('a b'), /Invalid task id/)
})
