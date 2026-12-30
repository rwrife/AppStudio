import { z } from 'zod'
import type { MindNode, ProjectType } from './types'

/**
 * File-based import of bundles exported by the sibling studio apps. This module only validates manifests and
 * turns them into resource contracts; reading files (confined to a user-selected folder) happens in main.
 *
 * Supported formats are taken from what each studio writes today, not from a separately agreed contract:
 * - WorldStudio `world-studio/1`: the `world.json` written by "Export scene bundle" (src/main/world.ts worldManifest).
 */

/** A path inside an exported bundle: relative, forward or back slashes, no drive, root, `..` or control characters. */
export const bundlePathSchema = z.string().min(1).max(260).refine(value =>
  !/[\u0000-\u001f]/.test(value) && !/^([a-zA-Z]:|[\\/])/.test(value) && !value.split(/[\\/]/).some(part => part === '..' || part === ''),
  'Bundle paths must be relative to the bundle folder and stay inside it.')

const name = (max: number) => z.string().max(max)
const vector = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()])

export const worldManifestSchema = z.object({
  format: z.literal('world-studio/1'),
  title: name(120).min(1),
  createdAt: name(64).optional(),
  location: name(600).default(''),
  style: name(600).default(''),
  seed: z.number().int().optional(),
  units: name(32).default('metres'),
  up: name(8).default('+Y'),
  concept: bundlePathSchema.optional(),
  scene: bundlePathSchema.optional(),
  note: name(600).optional(),
  items: z.array(z.object({
    id: name(64).min(1),
    kind: z.enum(['environment', 'prop']),
    name: name(120).min(1),
    description: name(600).default(''),
    quantity: z.number().int().min(0).max(1000).default(1),
    reference: bundlePathSchema.optional(),
    model: bundlePathSchema.optional(),
    textured: z.boolean().default(false),
    instances: z.array(z.object({ position: vector, rotationY: z.number().finite(), scale: z.number().finite() })).max(1000).default([])
  })).max(500)
})
export type WorldManifest = z.infer<typeof worldManifestSchema>

/** A resource node ready to add to a blueprint, plus the bundle files its contract names. */
export type ImportedResource = Pick<MindNode, 'kind' | 'resourceMode' | 'title' | 'summary' | 'acceptance'> & {
  /** Bundle-relative paths of every file the contract mentions; main checks each exists before adding the node. */
  files: string[]
}

const clip = (value: string, max: number) => value.length <= max ? value : `${value.slice(0, max - 1)}…`
const posix = (path: string) => path.replace(/\\/g, '/')

/** Turns a WorldStudio export into an Externally provided Asset (games) or Resource (apps) contract. */
export function worldResource(manifest: WorldManifest, projectType: ProjectType, folder?: string): ImportedResource {
  const models = manifest.items.filter(item => item.model)
  const files = [manifest.scene, manifest.concept, ...manifest.items.flatMap(item => [item.model, item.reference])]
    .filter((path): path is string => !!path).map(posix)
  const header = [
    `Externally provided WorldStudio scene bundle (format world-studio/1): ${manifest.title}.`,
    folder && `Bundle folder: ${clip(folder, 400)}.`,
    manifest.location && `Location: ${manifest.location}.`,
    manifest.style && `Style: ${manifest.style}.`,
    `Static GLB meshes, no rigging or animation; units ${manifest.units}, ${manifest.up} up; each model is normalised to unit size with its base centred at y=0 before instance transforms. Paths are relative to the bundle folder.`,
    manifest.scene && `Assembled scene: ${posix(manifest.scene)}.`
  ].filter(Boolean).join(' ')
  const lines = models.map(item => `- ${item.name} (${item.kind}${item.textured ? ', textured' : ''}): ${posix(item.model!)}, ${item.instances.length} placed instance${item.instances.length === 1 ? '' : 's'}`)
  let summary = header
  for (const [index, line] of lines.entries()) {
    const rest = lines.length - index - 1
    const more = rest ? `\n…and ${rest} more model${rest === 1 ? '' : 's'} listed in world.json.` : ''
    if (`${summary}\n${line}${more}`.length > 2000) { summary += `\n…and ${lines.length - index} more model${lines.length - index === 1 ? '' : 's'} listed in world.json.`; break }
    summary += `\n${line}`
  }
  return {
    kind: projectType === 'game' ? 'asset' : 'resource',
    resourceMode: 'external',
    title: clip(`${manifest.title} (WorldStudio)`, 120),
    summary: clip(summary, 2000),
    acceptance: [
      'Load the imported files from their bundle paths; do not regenerate, rename or replace them.',
      manifest.scene ? 'Use the assembled scene GLB for the layout, or place each model with the instance transforms in world.json.' : 'Place each model with the instance transforms in world.json.',
      'Treat the meshes as static: no rigging, skinning or animation.'
    ],
    files: [...new Set(files)]
  }
}
