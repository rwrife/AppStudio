import { lstat, readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { worldManifestSchema, worldResource, type ImportedResource } from '../shared/studio-import'
import { projectTypeSchema } from '../shared/types'

/** world.json manifests are small; anything bigger is not a WorldStudio export. */
export const maxManifestBytes = 2 * 1024 * 1024

const inside = (root: string, path: string) => {
  const rel = relative(root, path)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).includes('..')
}

/**
 * Reads a WorldStudio scene bundle from a folder the user selected. File-based only: no network access.
 * The manifest is validated with zod, and every file it names must be a regular file whose real path (after
 * resolving symlinks and junctions) stays inside the bundle folder. Returns the resource contract to add;
 * the bundle is never modified.
 */
export async function readWorldBundle(folder: unknown, projectType: unknown = 'app'): Promise<ImportedResource & { folder: string }> {
  if (typeof folder !== 'string' || !folder.trim() || !isAbsolute(folder)) throw new Error('Choose the exported WorldStudio bundle folder.')
  const type = projectTypeSchema.parse(projectType)
  const root = await realpath(folder).catch(() => { throw new Error('The selected bundle folder does not exist.') })
  if (!(await stat(root)).isDirectory()) throw new Error('The selected bundle path is not a folder.')
  const manifestPath = join(root, 'world.json')
  const info = await lstat(manifestPath).catch(() => undefined)
  if (!info?.isFile()) throw new Error('This folder has no world.json. Choose a folder made by WorldStudio\'s Export scene bundle.')
  if (info.size > maxManifestBytes) throw new Error('world.json is too large to be a WorldStudio manifest.')
  let raw: unknown
  try { raw = JSON.parse(await readFile(manifestPath, 'utf8')) } catch { throw new Error('world.json is not valid JSON.') }
  const parsed = worldManifestSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new Error(`world.json is not a supported WorldStudio bundle (${issue.path.join('.') || 'manifest'}: ${issue.message}).`)
  }
  const resource = worldResource(parsed.data, type, root)
  const missing: string[] = []
  for (const file of resource.files) {
    const target = join(root, ...file.split('/'))
    const real = await realpath(target).catch(() => undefined)
    if (!real) { missing.push(file); continue }
    if (!inside(root, real)) throw new Error(`${file} points outside the bundle folder.`)
    if (!(await stat(real)).isFile()) missing.push(file)
  }
  if (missing.length) throw new Error(`The bundle is missing files listed in world.json: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` and ${missing.length - 5} more` : ''}.`)
  return { ...resource, folder: root }
}
