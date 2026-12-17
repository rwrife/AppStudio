import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Blueprint, MindNode } from '../src/shared/types'
import { Studio } from '../src/main/studio'
import { execFileSync } from 'node:child_process'
import { git } from '../src/main/git'
import { runOutcome } from '../src/shared/plan'
import { startMockServer } from './fixtures/mock-openai.mjs'

const node = (id: string, kind: MindNode['kind'], parentId: string | null = 'root'): MindNode => ({
  id, kind, parentId, title: id, summary: '', questions: [], acceptance: [], status: 'draft', position: { x: 0, y: 0 }
})
const branchOf = (taskId: string) => `app-studio/${taskId}`
const fixture = (): Blueprint => ({
  id: 'bp', name: 'Worktrees', createdAt: '', updatedAt: '', outputDir: '',
  nodes: [node('root', 'app', null), node('login', 'feature'), node('profile', 'feature', 'login'), node('help', 'screen')],
  connections: []
})

async function build(options: { sharedFile?: string, unresolvedConflicts?: boolean }) {
  const dir = await mkdtemp(join(tmpdir(), 'app-studio-worktrees-'))
  const mock = await startMockServer({ ...options, delayAgentMs: 50 })
  const studio = new Studio(join(dir, 'data'), join(dir, 'docs'))
  await studio.load()
  await studio.saveSettings({ ...studio.snapshot().settings, provider: 'local', localEndpoint: mock.url, maxParallelAgents: 2 })
  await studio.saveBlueprint(fixture())
  await studio.startBuild('bp')
  for (let i = 0; i < 1000 && studio.snapshot().run?.status === 'running'; i++) await new Promise(resolve => setTimeout(resolve, 20))
  const run = studio.snapshot().run!
  // Test-only reads; App Studio's own Git calls go through the safe-argument guard.
  const out = async (args: string[]) => execFileSync('git', args, { cwd: run.outputDir, encoding: 'utf8' }).trim()
  const cleanup = async () => { await mock.close(); await rm(dir, { recursive: true, force: true }) }
  return { run, out, cleanup, mock, studio }
}

test('each node agent works on its own branch and its work is merged back', async () => {
  const { run, out, cleanup, studio } = await build({})
  try {
    assert.equal(run.status, 'done', run.tasks.map(task => `${task.id}:${task.status}:${task.error ?? ''}`).join('\n'))
    assert.equal(run.isolation, 'worktrees')
    const branches = (await out(['branch', '--list', 'app-studio/*', '--format=%(refname:short)'])).split('\n').sort()
    assert.deepEqual(branches, ['app-studio/agent-help', 'app-studio/agent-login', 'app-studio/agent-profile'])
    assert.equal((await git(run.outputDir, ['merge-base', '--is-ancestor', 'app-studio/agent-login', 'app-studio/agent-profile'])).code, 0, 'a dependant branches from its merged dependency')
    for (const branch of branches) assert.equal((await git(run.outputDir, ['merge-base', '--is-ancestor', branch, 'HEAD'])).code, 0, `${branch} is merged`)
    const notes = (await readdir(run.outputDir)).filter(name => name.startsWith('task-'))
    assert.equal(notes.length, run.tasks.length, 'every agent\'s files are in the project')
    assert.deepEqual(await readdir(join(run.outputDir, '.worktrees')), [], 'worktrees are removed once merged')
    assert.equal(await out(['worktree', 'list', '--porcelain']).then(text => text.split('\n').filter(line => line.startsWith('worktree ')).length), 1)
    assert.deepEqual([...new Set((await out(['log', '--all', '--format=%an <%ae>|%cn'])).split('\n'))], ['App Studio <app-studio@localhost>|App Studio'])
    assert.match(await readFile(join(run.outputDir, '.gitignore'), 'utf8'), /^\.worktrees\/$/m)
    assert.equal(await out(['remote']), '', 'no remotes are added')
    // Each task's review diff is exactly what it merged: its own notes, nothing from its neighbours.
    for (const task of run.tasks.filter(item => item.role === 'agent')) {
      const diff = await studio.taskDiff(task.id)
      assert.equal(diff.merged, true)
      assert.deepEqual(diff.files.map(file => [file.status, file.additions, file.deletions]), [['A', 3, 0]], task.id)
      assert.ok(diff.patch.includes(`] ${task.nodeId}.`), task.id)
      assert.match(diff.files[0].path, /^task-\d+\/NOTES\.md$/)
    }
    const foundation = await studio.taskDiff('foundation')
    assert.equal(foundation.merged, true)
    assert.equal(foundation.from, run.tasks.find(task => task.id === 'foundation')!.baseCommit)
    await assert.rejects(studio.taskDiff('nope'), /No task nope/)
  } finally { await cleanup() }
})

test('two agents editing the same file: the clashing agent resolves the conflict in its worktree before it is merged', async () => {
  const { run, out, cleanup, mock } = await build({ sharedFile: 'SHARED.md' })
  try {
    assert.equal(run.status, 'done', run.tasks.map(task => `${task.id}:${task.status}:${task.error ?? ''}`).join('\n'))
    const resolved = run.tasks.filter(task => task.resolvedConflicts)
    assert.ok(resolved.length >= 1, 'at least one parallel agent hit and resolved a clash')
    for (const task of resolved) {
      assert.deepEqual(task.resolvedConflicts, ['SHARED.md'])
      assert.equal(task.conflicts, undefined)
      assert.match(task.log, /Asking the agent to resolve the conflict[\s\S]*resolved the conflict in SHARED\.md[\s\S]*Merged this node's changes/)
      assert.equal(task.verification?.status, 'skipped', 'Local models cannot run the check, so it is recorded as skipped, not passed')
    }
    const prompts = mock.requests.filter(body => body.tools).map(body => body.messages.find((item: { role: string }) => item.role === 'user')?.content ?? '').filter(text => text.startsWith('Merge conflict'))
    assert.ok(prompts.length >= resolved.length)
    assert.match(prompts[0], /- SHARED\.md[\s\S]*Keep the intent of both sides[\s\S]*Do not run Git commands[\s\S]*Original task:/)
    for (const branch of run.tasks.filter(task => task.role === 'agent').map(task => branchOf(task.id)))
      assert.equal((await git(run.outputDir, ['merge-base', '--is-ancestor', branch, 'HEAD'])).code, 0, `${branch} is merged`)
    assert.doesNotMatch(await readFile(join(run.outputDir, 'SHARED.md'), 'utf8'), /^<{7}/m)
    assert.equal(await out(['status', '--porcelain', '--untracked-files=no']), '')
  } finally { await cleanup() }
})

test('a clash the agent cannot resolve is reported with its conflicting files and never merged', async () => {
  const { run, out, cleanup, studio } = await build({ sharedFile: 'SHARED.md', unresolvedConflicts: true })
  try {
    assert.equal(run.status, 'failed')
    const parallel = run.tasks.filter(task => task.id === 'agent-login' || task.id === 'agent-help')
    const winner = parallel.find(task => task.status === 'done')
    const loser = parallel.find(task => task.status === 'conflict')
    assert.ok(winner && loser, parallel.map(task => `${task.id}:${task.status}:${task.error ?? ''}`).join('\n'))
    assert.deepEqual(loser.conflicts, ['SHARED.md'])
    assert.match(loser.error ?? '', /clash.*left conflict markers.*SHARED\.md/)
    assert.equal(loser.resolvedConflicts, undefined)
    assert.equal(winner.conflicts, undefined)
    assert.equal(await out(['show', `${branchOf(winner.id)}:SHARED.md`]).then(text => text.includes(`] ${winner.nodeId}.`)), true)
    assert.ok(!(await readFile(join(run.outputDir, 'SHARED.md'), 'utf8')).includes(`] ${loser.nodeId}.`), 'the clashing agent did not overwrite the merged file')
    assert.equal(await out(['status', '--porcelain', '--untracked-files=no']), '', 'the aborted merge leaves no conflict markers behind')
    assert.notEqual((await git(run.outputDir, ['merge-base', '--is-ancestor', branchOf(loser.id), 'HEAD'])).code, 0, 'the clashing branch is kept but not merged')
    assert.equal(run.tasks.find(task => task.id === 'integrate')!.status, 'skipped')
    assert.ok(!run.tasks.some(task => task.status === 'failed'), 'a clash is reported as a conflict, not a plain failure')
    // The clashing node's unmerged branch stays reviewable; the winner's diff is what it merged.
    const unmerged = await studio.taskDiff(loser.id)
    assert.equal(unmerged.merged, false)
    assert.equal(unmerged.to, branchOf(loser.id))
    assert.deepEqual(unmerged.files.map(file => file.path), ['SHARED.md'])
    assert.ok(unmerged.patch.includes(`] ${loser.nodeId}.`))
    assert.equal((await studio.taskDiff(winner.id)).merged, true)
    await assert.rejects(studio.taskDiff('integrate'), /no recorded changes/)
    assert.match(runOutcome(run), /^Build failed: 0 failed, 1 with merge conflicts, 1 not run\. Retry to re-run the clashing nodes/)
  } finally { await cleanup() }
})
