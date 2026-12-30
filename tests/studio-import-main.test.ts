import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { maxManifestBytes, readWorldBundle } from '../src/main/studio-import'

const manifest = {
  format: 'world-studio/1', title: 'Mossy Ruins', location: 'a forest temple', style: 'low poly', units: 'metres', up: '+Y', scene: 'scene.glb',
  items: [{ id: 'a', kind: 'prop', name: 'Pillar', description: '', quantity: 1, model: 'models/pillar.glb', textured: false, instances: [{ position: [0, 0, 0], rotationY: 0, scale: 1 }] }]
}

async function bundle(content: unknown = manifest, files = ['scene.glb', 'models/pillar.glb']) {
  const dir = await mkdtemp(join(tmpdir(), 'app-studio-world-'))
  await mkdir(join(dir, 'models'))
  for (const file of files) await writeFile(join(dir, file), 'glTF')
  await writeFile(join(dir, 'world.json'), typeof content === 'string' ? content : JSON.stringify(content))
  return dir
}

test('a complete bundle becomes an external asset contract without changing the folder', async () => {
  const dir = await bundle()
  try {
    const resource = await readWorldBundle(dir, 'game')
    assert.equal(resource.kind, 'asset')
    assert.equal(resource.resourceMode, 'external')
    assert.deepEqual(resource.files, ['scene.glb', 'models/pillar.glb'])
    assert.ok(resource.summary.includes(`Bundle folder: ${resource.folder}.`), 'agents are told where the bundle lives')
    assert.equal((await readWorldBundle(dir)).kind, 'resource')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('folders without a valid world.json are rejected with a clear message', async () => {
  await assert.rejects(readWorldBundle('relative/path'), /Choose the exported WorldStudio bundle folder/)
  await assert.rejects(readWorldBundle(join(tmpdir(), 'app-studio-does-not-exist-xyz')), /does not exist/)
  const empty = await mkdtemp(join(tmpdir(), 'app-studio-world-'))
  const broken = await bundle('{not json')
  const wrong = await bundle({ ...manifest, format: 'world-studio/9' })
  const huge = await bundle(' '.repeat(maxManifestBytes + 1))
  try {
    await assert.rejects(readWorldBundle(empty), /no world\.json/)
    await assert.rejects(readWorldBundle(broken), /not valid JSON/)
    await assert.rejects(readWorldBundle(wrong), /not a supported WorldStudio bundle \(format/)
    await assert.rejects(readWorldBundle(huge), /too large/)
    await assert.rejects(readWorldBundle(empty, 'spreadsheet'))
  } finally { for (const dir of [empty, broken, wrong, huge]) await rm(dir, { recursive: true, force: true }) }
})

test('every listed file must exist inside the bundle', async () => {
  const missing = await bundle(manifest, ['scene.glb'])
  const escaping = await bundle({ ...manifest, scene: '../scene.glb' })
  try {
    await assert.rejects(readWorldBundle(missing), /missing files listed in world\.json: models\/pillar\.glb/)
    await assert.rejects(readWorldBundle(escaping), /not a supported WorldStudio bundle/)
  } finally { for (const dir of [missing, escaping]) await rm(dir, { recursive: true, force: true }) }
})

test('a link that resolves outside the bundle is refused', async () => {
  const outside = await mkdtemp(join(tmpdir(), 'app-studio-outside-'))
  const dir = await bundle(manifest, ['scene.glb'])
  try {
    await mkdir(join(outside, 'models'))
    await writeFile(join(outside, 'models', 'pillar.glb'), 'secret')
    await rm(join(dir, 'models'), { recursive: true })
    // A directory junction needs no special rights on Windows; elsewhere it is a normal directory symlink.
    await symlink(join(outside, 'models'), join(dir, 'models'), 'junction')
    await assert.rejects(readWorldBundle(dir), /models\/pillar\.glb points outside the bundle folder/)
  } finally { for (const path of [dir, outside]) await rm(path, { recursive: true, force: true }) }
})
