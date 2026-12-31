import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bundlePathSchema, provenanceFileFor, soundProvenanceSchema, soundResource, worldManifestSchema, worldResource } from '../src/shared/studio-import'
import { mindNodeSchema } from '../src/shared/types'

// Shape copied from WorldStudio's worldManifest() (src/main/world.ts), the world.json in "Export scene bundle".
const exported = {
  format: 'world-studio/1', title: 'Mossy Ruins', createdAt: '2026-12-01T00:00:00.000Z', location: 'a forest temple', style: 'low poly', seed: 7,
  units: 'metres', up: '+Y', footprint: 12, concept: 'concept.png', scene: 'scene.glb', note: 'Static meshes only.',
  items: [
    { id: 'a1', kind: 'environment', name: 'Temple floor', description: '', quantity: 1, origin: 'environment', boxes: [], reference: 'references/temple-floor.png', model: 'models/temple-floor.glb', textured: true, status: { reference: 'complete', model: 'complete' }, instances: [{ position: [0, 0, 0], rotationY: 0, scale: 1 }] },
    { id: 'b2', kind: 'prop', name: 'Pillar', description: 'cracked', quantity: 2, origin: 'listed', boxes: [], model: 'models/pillar.glb', textured: false, status: { reference: 'skipped', model: 'complete' }, instances: [{ position: [1, 0, 2], rotationY: 0.5, scale: 1 }, { position: [-1, 0, 2], rotationY: 0, scale: 1 }] },
    { id: 'c3', kind: 'prop', name: 'Urn', description: '', quantity: 1, origin: 'detected', boxes: [], textured: false, status: { reference: 'failed', model: 'failed' }, instances: [] }
  ]
}

test('bundle paths must stay inside the bundle folder', () => {
  for (const ok of ['scene.glb', 'models/pillar.glb', 'models\\pillar.glb', 'a b/c.png']) assert.equal(bundlePathSchema.safeParse(ok).success, true, ok)
  for (const bad of ['', '../secret.glb', 'models/../../x', 'C:\\Users\\x.glb', 'c:x.glb', '/etc/passwd', '\\\\server\\share\\x', 'models//x.glb', 'a\u0000b', 'x'.repeat(261)])
    assert.equal(bundlePathSchema.safeParse(bad).success, false, JSON.stringify(bad))
})

test('a real WorldStudio world.json validates and unknown fields are ignored', () => {
  const manifest = worldManifestSchema.parse(exported)
  assert.equal(manifest.items.length, 3)
  assert.equal('footprint' in manifest, false)
  assert.equal(worldManifestSchema.safeParse({ ...exported, format: 'world-studio/2' }).success, false)
  assert.equal(worldManifestSchema.safeParse({ ...exported, scene: '../scene.glb' }).success, false)
  assert.equal(worldManifestSchema.safeParse({ ...exported, items: [{ ...exported.items[0], model: 'D:/models/x.glb' }] }).success, false)
})

test('a world becomes an externally provided Asset contract for games and a Resource for apps', () => {
  const manifest = worldManifestSchema.parse(exported)
  const game = worldResource(manifest, 'game')
  assert.equal(game.kind, 'asset')
  assert.equal(game.resourceMode, 'external')
  assert.equal(game.title, 'Mossy Ruins (WorldStudio)')
  assert.match(game.summary, /world-studio\/1/)
  assert.match(game.summary, /Assembled scene: scene\.glb/)
  assert.match(game.summary, /- Temple floor \(environment, textured\): models\/temple-floor\.glb, 1 placed instance$/m)
  assert.match(game.summary, /- Pillar \(prop\): models\/pillar\.glb, 2 placed instances/)
  assert.doesNotMatch(game.summary, /Urn/, 'items without a model are not promised')
  assert.deepEqual(game.files, ['scene.glb', 'concept.png', 'models/temple-floor.glb', 'references/temple-floor.png', 'models/pillar.glb'])
  assert.equal(worldResource(manifest, 'app').kind, 'resource')
  const node = mindNodeSchema.parse({ id: 'n', parentId: 'root', status: 'draft', position: { x: 0, y: 0 }, ...game })
  assert.equal(node.resourceMode, 'external')
})

test('large worlds stay within the node summary limit and say how many models were left out', () => {
  const items = Array.from({ length: 200 }, (_, index) => ({ ...exported.items[1], id: `p${index}`, name: `Pillar number ${index}`, model: `models/pillar-${index}.glb` }))
  const resource = worldResource(worldManifestSchema.parse({ ...exported, items }), 'game')
  assert.ok(resource.summary.length <= 2000)
  assert.match(resource.summary, /…and \d+ more models listed in world\.json\.$/)
  assert.equal(resource.files.filter(file => file.startsWith('models/')).length, 200)
})

test('backslash bundle paths are normalised to forward slashes', () => {
  const resource = worldResource(worldManifestSchema.parse({ ...exported, scene: undefined, items: [{ ...exported.items[1], model: 'models\\pillar.glb' }] }), 'app')
  assert.deepEqual(resource.files, ['concept.png', 'models/pillar.glb'])
  assert.match(resource.acceptance[1], /^Place each model/)
})

// Shape copied from SoundStudio's take export (src/main/takes.ts export), the <name>.provenance.json beside the audio.
const take = {
  exportedBy: 'Sound Studio', exportedAt: '2026-12-20T10:00:00.000Z', audioFile: 'after-hours.wav',
  take: { id: '0f8fad5b-d9cb-469f-a165-70867728950e', createdAt: '2026-12-20T09:59:00.000Z', title: 'After hours', workspace: 'music' },
  audio: { format: 'wav', sampleRate: 32000, channels: 1, bitsPerSample: 16, durationSeconds: 30.04, bytes: 1922604, fileName: 'x.wav' },
  request: { workspace: 'music', title: 'After hours', prompt: 'lo-fi piano  with vinyl crackle', category: 'Lo-fi', mood: 'Calm', durationSeconds: 30, tempo: 80, musicKey: 'C minor', seed: 42, loop: true, instrumental: true, lyrics: '', profileId: 'musicgen-small', checkpoint: 'musicgen-small.safetensors', textEncoder: '', workflow: null },
  model: { profileId: 'musicgen-small', label: 'MusicGen Small', execution: 'local', checkpoint: 'musicgen-small.safetensors', textEncoder: null, workflowName: null, provider: null },
  backend: { type: 'comfyui', endpoint: 'http://127.0.0.1:8188', promptId: 'p', comfyuiVersion: null, output: {}, remoteNodes: [] },
  workflow: { 1: { class_type: 'SaveAudio', inputs: {} } }, audioChecks: null
}

test('a real SoundStudio provenance record validates and unknown fields are ignored', () => {
  const record = soundProvenanceSchema.parse(take)
  assert.equal(record.audio.format, 'wav')
  assert.equal('workflow' in record, false)
  assert.equal(provenanceFileFor(record.audioFile), 'after-hours.provenance.json')
  for (const audioFile of ['../after-hours.wav', 'takes/after-hours.wav', 'C:\\after-hours.wav', 'after-hours.mp3', 'after-hours.flac'])
    assert.equal(soundProvenanceSchema.safeParse({ ...take, audioFile }).success, false, audioFile)
  assert.equal(soundProvenanceSchema.safeParse({ ...take, exportedBy: 'Other Studio' }).success, false)
  assert.equal(soundProvenanceSchema.safeParse({ ...take, audio: { ...take.audio, format: 'flac' }, audioFile: 'a.FLAC' }).success, true)
})

test('a music take becomes an externally provided Audio contract for games and a Resource for apps', () => {
  const record = soundProvenanceSchema.parse(take)
  const game = soundResource(record, 'game', 'C:\\Music')
  assert.equal(game.kind, 'audio')
  assert.equal(game.resourceMode, 'external')
  assert.equal(game.title, 'After hours (SoundStudio)')
  assert.match(game.summary, /^Externally provided SoundStudio music track: After hours\. Folder: C:\\Music\./)
  assert.match(game.summary, /Audio file: after-hours\.wav \(WAV, 32000 Hz, mono, 16-bit, 30 s\); its provenance record after-hours\.provenance\.json/)
  assert.match(game.summary, /Tempo: 80 BPM\. Key: C minor\. Instrumental\. Generated as a loop\./)
  assert.match(game.summary, /Model: MusicGen Small \(local\)\. Prompt: lo-fi piano with vinyl crackle$/)
  assert.match(game.acceptance[1], /^Play it looped/)
  assert.deepEqual(game.files, ['after-hours.wav'])
  assert.equal(soundResource(record, 'app').kind, 'resource')
  const node = mindNodeSchema.parse({ id: 'n', parentId: 'root', status: 'draft', position: { x: 0, y: 0 }, ...game })
  assert.equal(node.kind, 'audio')
})

test('a sound effect without a title uses its prompt and leaves out music details', () => {
  const effect = { ...take, take: { ...take.take, title: '', workspace: 'effects' }, audio: { ...take.audio, durationSeconds: null, channels: 2 },
    request: { ...take.request, prompt: 'door creaks open slowly in an old house '.repeat(90), loop: false } }
  const resource = soundResource(soundProvenanceSchema.parse(effect), 'game')
  assert.match(resource.title, /^door creaks open slowly in an old house door creaks open slo \(SoundStudio\)$/)
  assert.match(resource.summary, /sound effect/)
  assert.match(resource.summary, /\(WAV, 32000 Hz, stereo, 16-bit\)/)
  assert.doesNotMatch(resource.summary, /Tempo|Key:|Instrumental|loop\./)
  assert.ok(resource.summary.length <= 2000)
  assert.match(resource.acceptance[1], /^Play it as a one-shot/)
})
