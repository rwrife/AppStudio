import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { planBuild, retryTasks } from '../src/shared/plan'
import type { Blueprint, MindNode } from '../src/shared/types'
import { Studio } from '../src/main/studio'
import { startMockServer } from './fixtures/mock-openai.mjs'

const node = (id: string, kind: MindNode['kind'], parentId: string | null = 'root'): MindNode => ({
  id, kind, parentId, title: id, summary: '', questions: [], acceptance: [], status: 'draft', position: { x: 0, y: 0 }
})
const fixture = (): Blueprint => ({
  id: 'bp', name: 'Retry', createdAt: '', updatedAt: '', outputDir: '',
  nodes: [node('root', 'app', null), node('login', 'feature'), node('profile', 'feature', 'login'), node('help', 'screen')],
  connections: []
})

test('a retry keeps finished tasks and re-runs failed, skipped and new ones from the current plan', () => {
  const previous = planBuild(fixture())
  const status = { foundation: 'done', 'agent-login': 'failed', 'agent-profile': 'skipped', 'agent-help': 'done', integrate: 'skipped' } as const
  for (const task of previous) { task.status = status[task.id as keyof typeof status]; task.log = `log ${task.id}` }
  Object.assign(previous.find(task => task.id === 'agent-help')!, { attempts: 2, baseCommit: 'aaaaaaa', changes: { from: 'bbbbbbb', to: 'ccccccc' }, resolvedConflicts: ['SHARED.md'] })
  Object.assign(previous.find(task => task.id === 'agent-login')!, { baseCommit: 'ddddddd' })

  const edited = fixture()
  edited.nodes.push(node('settings', 'screen'))
  const tasks = retryTasks(planBuild(edited), previous)
  const byId = new Map(tasks.map(task => [task.id, task]))
  assert.deepEqual(tasks.map(task => [task.id, task.status]), [
    ['foundation', 'done'], ['agent-login', 'waiting'], ['agent-profile', 'waiting'], ['agent-help', 'done'], ['agent-settings', 'waiting'], ['integrate', 'waiting']
  ])
  assert.match(byId.get('agent-help')!.log, /^Kept from the previous run; not run again\.\n\nlog agent-help$/)
  assert.equal(byId.get('agent-help')!.attempts, 2)
  assert.deepEqual([byId.get('agent-help')!.baseCommit, byId.get('agent-help')!.changes, byId.get('agent-help')!.resolvedConflicts], ['aaaaaaa', { from: 'bbbbbbb', to: 'ccccccc' }, ['SHARED.md']], 'kept work stays reviewable')
  assert.equal(byId.get('agent-login')!.baseCommit, undefined, 're-run tasks record fresh commits')
  assert.equal(byId.get('agent-login')!.log, '', 're-run tasks start with a clean log')
  assert.deepEqual(byId.get('integrate')!.dependsOn, ['agent-login', 'agent-profile', 'agent-help', 'agent-settings'], 'dependencies come from the new plan')
})

test('retrying a failed build after editing the failed node re-runs only unfinished tasks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'app-studio-retry-'))
  const options: { failAgentFor?: string } = { failAgentFor: '[Feature] login.' }
  const mock = await startMockServer(options)
  const waitForRun = async (studio: Studio) => {
    for (let i = 0; i < 1500 && studio.snapshot().run?.status === 'running'; i++) await new Promise(resolve => setTimeout(resolve, 20))
    return studio.snapshot().run!
  }
  const agentPrompts = () => mock.requests.filter(body => body.tools && body.messages.at(-1).role === 'user')
    .map(body => (body.messages.find((item: { role: string }) => item.role === 'user').content as string).split('\n')[0])
  try {
    const studio = new Studio(join(dir, 'data'), join(dir, 'docs'))
    await studio.load()
    await studio.saveSettings({ ...studio.snapshot().settings, provider: 'local', localEndpoint: mock.url, maxParallelAgents: 2 })
    await studio.saveBlueprint(fixture())
    await assert.rejects(studio.startBuild('bp', { retryFailed: true }), /no failed or stopped build/)

    await studio.startBuild('bp')
    const first = await waitForRun(studio)
    assert.equal(first.status, 'failed')
    const statusOf = (run: typeof first) => Object.fromEntries(run.tasks.map(task => [task.id, task.status]))
    assert.deepEqual(statusOf(first), { foundation: 'done', 'agent-login': 'failed', 'agent-profile': 'skipped', 'agent-help': 'done', integrate: 'skipped' })
    const before = agentPrompts().length

    // The user edits the failed node; the fix also makes its agent succeed.
    const blueprint = studio.snapshot().blueprints[0]
    await studio.saveBlueprint({ ...blueprint, nodes: blueprint.nodes.map(item => item.id === 'login' ? { ...item, summary: 'Email and password sign-in.' } : item) })
    delete options.failAgentFor
    await studio.startBuild('bp', { retryFailed: true })
    assert.equal(studio.snapshot().blueprints[0].nodes.find(item => item.id === 'help')!.status, 'built', 'kept nodes stay built during the retry')
    const second = await waitForRun(studio)
    assert.equal(second.status, 'done')
    assert.notEqual(second.id, first.id)
    assert.ok(Object.values(statusOf(second)).every(status => status === 'done'))
    const rerun = agentPrompts().slice(before)
    assert.equal(rerun.length, 3, 'login, profile and integration re-run; foundation and help do not')
    assert.ok(!rerun.some(line => line.includes('[Screen] help.')))
    assert.ok(rerun.some(line => line.includes('[Feature] login.')))
    assert.match(second.tasks.find(task => task.id === 'agent-help')!.log, /^Kept from the previous run/)
    assert.equal((await studio.taskDiff('agent-help')).merged, true, 'merged work kept from the previous run is still reviewable')
    assert.ok(studio.snapshot().blueprints[0].nodes.filter(item => item.kind !== 'app').every(item => item.status === 'built'))
    await assert.rejects(studio.startBuild('bp', { retryFailed: true }), /no failed or stopped build/, 'a finished build has nothing to retry')
  } finally { await mock.close(); await rm(dir, { recursive: true, force: true }) }
})
