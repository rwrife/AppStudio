import { z } from 'zod'
import type { MindNode, ProjectType } from './types'

/**
 * File-based import of bundles exported by the sibling studio apps. This module only validates manifests and
 * turns them into resource contracts; reading files (confined to a user-selected folder) happens in main.
 *
 * Supported formats are taken from what each studio writes today, not from a separately agreed contract:
 * - WorldStudio `world-studio/1`: the `world.json` written by "Export scene bundle" (src/main/world.ts worldManifest).
 * - SoundStudio take export: the audio file plus the `<name>.provenance.json` written beside it (src/main/takes.ts export).
 *   The record has no format version, so it is recognised by `exportedBy: 'Sound Studio'`.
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

/** The audio file named by a SoundStudio record: a plain WAV or FLAC file name beside the record, no folders. */
const audioFileSchema = bundlePathSchema.refine(value => !/[\\/]/.test(value) && /\.(wav|flac)$/i.test(value),
  'The audio file must be a .wav or .flac file beside its provenance record.')

export const soundProvenanceSchema = z.object({
  exportedBy: z.literal('Sound Studio'),
  exportedAt: name(64).optional(),
  audioFile: audioFileSchema,
  take: z.object({
    id: name(64).optional(),
    createdAt: name(64).optional(),
    title: name(200).default(''),
    workspace: z.enum(['effects', 'music'])
  }),
  audio: z.object({
    format: z.enum(['wav', 'flac']),
    sampleRate: z.number().int().min(1).max(768000),
    channels: z.number().int().min(1).max(32),
    bitsPerSample: z.number().int().min(1).max(64),
    durationSeconds: z.number().finite().min(0).max(86400).nullable().default(null)
  }),
  request: z.object({
    prompt: name(4000).default(''),
    category: name(120).default(''),
    mood: name(120).default(''),
    tempo: z.number().finite().nullable().default(null),
    musicKey: name(32).default(''),
    seed: z.number().int().optional(),
    loop: z.boolean().default(false),
    instrumental: z.boolean().default(true)
  }),
  model: z.object({
    label: name(120).min(1),
    execution: z.enum(['local', 'cloud', 'workflow']).optional(),
    provider: name(120).nullable().default(null)
  })
}).refine(value => value.audioFile.toLowerCase().endsWith(`.${value.audio.format}`),
  { message: 'The audio file extension must match the recorded audio format.', path: ['audioFile'] })
export type SoundProvenance = z.infer<typeof soundProvenanceSchema>

/** The record SoundStudio writes beside an exported take: `<name>.wav` gets `<name>.provenance.json`. */
export const provenanceFileFor = (audioFile: string) => audioFile.replace(/\.[^.\\/]+$/, '.provenance.json')

const channelText = (channels: number) => channels === 1 ? 'mono' : channels === 2 ? 'stereo' : `${channels} channels`

/** Turns a SoundStudio take export into an Externally provided Audio (games) or Resource (apps) contract. */
export function soundResource(provenance: SoundProvenance, projectType: ProjectType, folder?: string): ImportedResource {
  const { take, audio, request, model } = provenance
  const music = take.workspace === 'music'
  const label = clip((take.title || request.prompt.slice(0, 60)).replace(/\s+/g, ' ').trim() || 'Sound Studio take', 100)
  const record = provenanceFileFor(provenance.audioFile)
  const format = [
    audio.format.toUpperCase(), `${audio.sampleRate} Hz`, channelText(audio.channels), `${audio.bitsPerSample}-bit`,
    audio.durationSeconds !== null && `${Math.round(audio.durationSeconds * 10) / 10} s`
  ].filter(Boolean).join(', ')
  const details = [
    request.category && `Category: ${request.category}.`,
    request.mood && `Mood: ${request.mood}.`,
    music && request.tempo !== null && `Tempo: ${request.tempo} BPM.`,
    music && request.musicKey && `Key: ${request.musicKey}.`,
    music && (request.instrumental ? 'Instrumental.' : 'Has vocals.'),
    request.loop && 'Generated as a loop.'
  ].filter(Boolean).join(' ')
  const summary = [
    `Externally provided SoundStudio ${music ? 'music track' : 'sound effect'}: ${label}.`,
    folder && `Folder: ${clip(folder, 400)}.`,
    `Audio file: ${provenance.audioFile} (${format}); its provenance record ${record} sits beside it. Paths are relative to the folder.`,
    details,
    `Model: ${model.label}${model.execution ? ` (${model.execution})` : ''}.`,
    request.prompt && `Prompt: ${clip(request.prompt.replace(/\s+/g, ' ').trim(), 1000)}`
  ].filter(Boolean).join(' ')
  return {
    kind: projectType === 'game' ? 'audio' : 'resource',
    resourceMode: 'external',
    title: clip(`${label} (SoundStudio)`, 120),
    summary: clip(summary, 2000),
    acceptance: [
      'Load the imported audio file from the folder unchanged; do not regenerate, re-encode or rename it.',
      request.loop ? 'Play it looped where the design calls for continuous sound.' : 'Play it as a one-shot unless the design asks for looping; it was not generated as a loop.',
      `Keep ${record} with the audio so its prompt, model and settings stay traceable.`
    ],
    files: [provenance.audioFile]
  }
}
