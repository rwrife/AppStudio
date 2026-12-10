import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkSummary } from '../src/shared/plan'
import type { BuildTask, Verification } from '../src/shared/types'

const task = (status: BuildTask['status'], check?: Verification['status'], attempts?: number): BuildTask => ({
  id: 'n1', nodeId: 'n1', title: 'Login', role: 'agent', dependsOn: [], status, log: '', attempts,
  verification: check && { status: check, commands: ['npm test'], output: '', detail: `Verification ${check}.` }
})

test('unchecked tasks have no check summary', () => {
  assert.equal(checkSummary(task('waiting')), undefined)
  assert.equal(checkSummary(task('done')), undefined)
})

test('a pass reports how many repairs it took', () => {
  assert.equal(checkSummary(task('done', 'passed', 1))?.label, 'Check passed')
  assert.equal(checkSummary(task('done', 'passed', 2))?.label, 'Check passed after 1 repair')
  assert.equal(checkSummary(task('done', 'passed', 3))?.label, 'Check passed after 2 repairs')
})

test('a failed check on a running task means a repair is in progress', () => {
  const summary = checkSummary(task('running', 'failed', 2))
  assert.equal(summary?.status, 'repairing')
  assert.equal(summary?.label, 'Check failed · repair 1 running')
})

test('final failures, errors and skips are never presented as passes', () => {
  assert.equal(checkSummary(task('failed', 'failed', 3))?.label, 'Check failed after 2 repairs')
  assert.equal(checkSummary(task('failed', 'error', 1))?.label, 'Check could not run')
  const skipped = checkSummary(task('done', 'skipped', 1))
  assert.equal(skipped?.status, 'skipped')
  assert.equal(skipped?.label, 'Check skipped')
  assert.deepEqual(skipped?.commands, ['npm test'])
})
