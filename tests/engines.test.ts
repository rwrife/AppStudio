import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { engineKindPrompt, engineScaffoldPrompt, gameEngineFor } from '../src/shared/engines'
import { agentPrompt } from '../src/shared/prompts'
import { planBuild } from '../src/shared/plan'
import { blueprintSchema, type Blueprint, type MindNode } from '../src/shared/types'

const node = (id: string, kind: MindNode['kind'], title: string, summary = '', answer = ''): MindNode => ({
  id, parentId: id === 'root' ? null : 'root', kind, title, summary, acceptance: [], status: 'draft', position: { x: 0, y: 0 },
  questions: answer ? [{ id: `${id}-q`, question: 'Which engine?', why: '', answer }] : []
})
const game = (...nodes: MindNode[]): Blueprint => ({
  id: 'bp', name: 'Game', createdAt: '', updatedAt: '', outputDir: '', projectType: 'game', connections: [],
  nodes: [node('root', 'app', 'Space shooter'), ...nodes]
})

test('apps have no game engine and keep the default web foundation', () => {
  const app: Blueprint = { ...game(node('arch', 'architecture', 'Stack', 'Phaser')), projectType: 'app' }
  assert.equal(gameEngineFor(app), undefined)
  assert.equal(engineScaffoldPrompt(app), undefined)
  assert.equal(engineKindPrompt(app, 'feature'), undefined)
  const legacy = { ...app }
  delete legacy.projectType
  assert.equal(gameEngineFor(legacy), undefined)
  const prompt = agentPrompt(app, planBuild(app)[0])
  assert.match(prompt, /default to a Vite \+ React \+ TypeScript web app/)
  assert.doesNotMatch(prompt, /Game engine:/)
})

test('architecture titles, summaries and answers choose the engine', () => {
  assert.equal(gameEngineFor(game(node('arch', 'architecture', 'Engine', 'Use Godot 4')))?.engine.id, 'godot')
  assert.equal(gameEngineFor(game(node('arch', 'architecture', 'Three.js renderer')))?.engine.id, 'three')
  assert.equal(gameEngineFor(game(node('arch', 'architecture', 'Engine', '', 'threejs with Vite')))?.engine.id, 'three')
  const phaser = gameEngineFor(game(node('arch', 'architecture', 'Engine', 'Phaser 3 + Vite')))
  assert.deepEqual([phaser?.engine.id, phaser?.chosen], ['phaser', true])
})

test('the engine named first wins, and only architecture nodes count', () => {
  assert.equal(gameEngineFor(game(node('arch', 'architecture', 'Engine', 'Godot 4, not Phaser')))?.engine.id, 'godot')
  const fallback = gameEngineFor(game(node('mech', 'mechanic', 'Lives', 'The player has three lives; ported from a Godot prototype')))
  assert.deepEqual([fallback?.engine.id, fallback?.chosen], ['phaser', false])
})

test('a game foundation prompt scaffolds the chosen engine and says when it used the default', () => {
  const godot = game(node('arch', 'architecture', 'Engine', 'Godot 4'), node('fox', 'entity', 'Fox'))
  const prompt = agentPrompt(godot, planBuild(godot)[0])
  assert.match(prompt, /Game engine: Godot 4 \(GDScript\), chosen by the Architecture decisions/)
  assert.match(prompt, /project\.godot/)
  assert.doesNotMatch(prompt, /default to a Vite \+ React/)
  const unchosen = game(node('fox', 'entity', 'Fox'))
  assert.match(agentPrompt(unchosen, planBuild(unchosen)[0]), /no Architecture decision names a supported engine, so use the default, Phaser 3 \+ Vite \+ TypeScript/)
})

test('game node agents get the engine template for their kind only', () => {
  const bp = game(node('arch', 'architecture', 'Engine', 'Three.js'), node('lvl', 'scene', 'Level 1'), node('ship', 'entity', 'Ship'), node('fire', 'mechanic', 'Firing'), node('menu', 'screen', 'Main menu'))
  const tasks = planBuild(bp)
  const prompt = (id: string) => agentPrompt(bp, tasks.find(task => task.nodeId === id)!)
  assert.match(prompt('lvl'), /Three\.js \+ Vite \+ TypeScript: Implement this scene or level as a module that builds a THREE\.Scene/)
  assert.match(prompt('ship'), /Implement this entity as a class that owns its THREE\.Object3D/)
  assert.match(prompt('fire'), /Implement this mechanic as a system the game loop calls/)
  assert.doesNotMatch(prompt('menu'), /Three\.js \+ Vite \+ TypeScript:/)
})

test('the Fox Run example scaffolds Phaser', async () => {
  const text = await readFile(join(import.meta.dirname, '..', 'examples', 'fox-run.blueprint.json'), 'utf8')
  const bp = blueprintSchema.parse(JSON.parse(text))
  assert.deepEqual(gameEngineFor(bp)?.engine.id, 'phaser')
  assert.equal(gameEngineFor(bp)?.chosen, true)
})
