import { projectTypeOf, type Blueprint, type NodeKind } from './types'

/** A game engine App Studio knows how to scaffold, with prompt templates for the game kinds that produce code. */
export type GameEngine = {
  id: 'phaser' | 'three' | 'godot'
  label: string
  /** Matches an Architecture decision that chooses this engine. */
  match: RegExp
  /** Foundation instructions: the project skeleton for this engine. */
  scaffold: string
  /** Per-kind instructions for node agents. */
  kinds: Partial<Record<NodeKind, string>>
}

export const gameEngines: GameEngine[] = [
  {
    id: 'phaser',
    label: 'Phaser 3 + Vite + TypeScript',
    match: /\bphaser\b/i,
    scaffold: 'Scaffold a Phaser 3 + Vite + TypeScript browser game: package.json with dev, build and test scripts (Vitest for logic tests), vite.config.ts, index.html, src/main.ts creating the Phaser.Game with the scene list, src/scenes/ for scenes, src/entities/ for game objects, src/systems/ for mechanics, src/shared/ for shared types and constants, and public/assets/ for sprites, audio and fonts with a preload scene that loads them by key.',
    kinds: {
      scene: 'Implement this scene as a Phaser.Scene subclass with a unique key; create the entities and register the mechanics it composes in create(), drive them in update(), and add it to the scene list in src/main.ts.',
      entity: 'Implement this entity as a class wrapping a Phaser sprite or container (often with an Arcade Physics body), with an explicit constructor taking the scene and position, and keep its rules testable without a running game where practical.',
      mechanic: 'Implement this mechanic as a system module the scenes call from create() and update(); keep its state and rules in plain TypeScript so they can be unit tested without Phaser.'
    }
  },
  {
    id: 'three',
    label: 'Three.js + Vite + TypeScript',
    match: /\bthree(?:\.js|js)\b/i,
    scaffold: 'Scaffold a Three.js + Vite + TypeScript browser game: package.json with dev, build and test scripts (Vitest for logic tests), vite.config.ts, index.html, src/main.ts with the renderer, camera, resize handling and a fixed-timestep game loop, src/scenes/ for levels, src/entities/ for game objects, src/systems/ for mechanics, src/shared/ for shared types, and public/assets/ for models, textures and audio loaded through a shared asset loader.',
    kinds: {
      scene: 'Implement this scene or level as a module that builds a THREE.Scene (lights, environment, entities), exposes enter/exit/update(dt) hooks for the game loop and disposes its geometry, materials and textures when it exits.',
      entity: 'Implement this entity as a class that owns its THREE.Object3D and state, with update(dt) and dispose() methods; keep its gameplay rules testable without WebGL where practical.',
      mechanic: 'Implement this mechanic as a system the game loop calls with update(dt); keep its state and rules in plain TypeScript so they can be unit tested without a renderer.'
    }
  },
  {
    id: 'godot',
    label: 'Godot 4 (GDScript)',
    match: /\bgodot\b/i,
    scaffold: 'Scaffold a Godot 4 project: project.godot with the main scene, input map and autoloads, scenes/ for .tscn scenes, entities/ for entity scenes and scripts, systems/ for mechanics (autoload singletons or reusable nodes), assets/ for sprites, models and audio, and a README explaining how to open and run it in Godot 4 and how to run headless checks (godot --headless). Do not add an npm toolchain unless the blueprint asks for one.',
    kinds: {
      scene: 'Implement this scene as a .tscn scene with an attached GDScript script; instance its entity scenes, connect mechanics through signals and reference it from project.godot or the scene that loads it.',
      entity: 'Implement this entity as its own .tscn scene with a GDScript script on a suitable root node (CharacterBody2D/3D, Area2D, etc.), exposing tunable values with @export and reporting events through signals.',
      mechanic: 'Implement this mechanic as a GDScript system (an autoload singleton or a reusable node) that communicates through signals, with its rules in functions that can be checked headlessly.'
    }
  }
]

/** Used when a game blueprint has no Architecture decision naming a known engine. */
export const defaultGameEngine = gameEngines[0]

/**
 * The engine a game blueprint's Architecture nodes choose: the known engine named earliest in their titles,
 * summaries and answers. Apps have no engine. A game without a recognised choice gets the default engine.
 */
export function gameEngineFor(blueprint: Blueprint): { engine: GameEngine; chosen: boolean } | undefined {
  if (projectTypeOf(blueprint) !== 'game') return undefined
  const text = blueprint.nodes.filter(node => node.kind === 'architecture')
    .map(node => [node.title, node.summary, ...node.questions.map(item => item.answer)].join('\n')).join('\n')
  const found = gameEngines.map(engine => ({ engine, index: text.search(engine.match) }))
    .filter(item => item.index >= 0).sort((a, b) => a.index - b.index)[0]
  return found ? { engine: found.engine, chosen: true } : { engine: defaultGameEngine, chosen: false }
}

/** Foundation scaffold instructions for a game, or undefined for an app. */
export function engineScaffoldPrompt(blueprint: Blueprint) {
  const choice = gameEngineFor(blueprint)
  if (!choice) return undefined
  const { engine, chosen } = choice
  return [
    chosen
      ? `Game engine: ${engine.label}, chosen by the Architecture decisions in AGENTS.md.`
      : `Game engine: no Architecture decision names a supported engine, so use the default, ${engine.label}, unless AGENTS.md clearly chooses another engine.`,
    engine.scaffold,
    'Record the engine, the folder for each scene, entity and mechanic, and the asset keys or paths in APP_STUDIO.md so node agents follow the same structure.'
  ].join('\n')
}

/** Engine-specific instructions for a game node agent, or undefined when none apply. */
export function engineKindPrompt(blueprint: Blueprint, kind: NodeKind) {
  const engine = gameEngineFor(blueprint)?.engine
  const template = engine?.kinds[kind]
  return engine && template ? `${engine.label}: ${template} Follow the folder layout in APP_STUDIO.md.` : undefined
}
