import { blueprintSchema, buildDependencies, contextKinds, executionTaskId, isCodeNode, isResourceNode, projectTypeOf, resourceOwner, type Blueprint, type BuildRun, type BuildTask, type MindNode, type NodeConnection, type NodeKind, type Verification } from './types'

export const kindLabels: Record<NodeKind, string> = {
  app: 'App', unspecified: 'Auto-detect', feature: 'Feature', screen: 'Screen', data: 'Data', integration: 'Integration', resource: 'Resource',
  ux: 'UX design', architecture: 'Architecture', rule: 'Business rule', constraint: 'Constraint',
  scene: 'Scene', entity: 'Entity', mechanic: 'Mechanic', gamedesign: 'Game design', asset: 'Asset', audio: 'Audio'
}

export { contextKinds } from './types'
/** Inferred game build order: scenes use the mechanics and entities they stage, and mechanics act on entities. */
const gameInputKinds: Partial<Record<NodeKind, NodeKind[]>> = { scene: ['entity', 'mechanic'], mechanic: ['entity'] }
export const isBuildable = isCodeNode
export const connectionLabels = { dependency: 'input/output', similar: 'similar', defines: 'defines', references: 'references' } as const

export function defaultConnection(blueprint: Blueprint, link: Omit<NodeConnection, 'kind'>): NodeConnection {
  const dependency: NodeConnection = { ...link, kind: 'dependency' }
  const duplicate = blueprint.connections.some(item => item.sourceId === link.sourceId && item.targetId === link.targetId && item.kind === 'dependency')
  if (duplicate || blueprintSchema.safeParse({ ...blueprint, connections: [...blueprint.connections, dependency] }).success) return dependency
  return { ...link, kind: 'similar' }
}

export function resourceProblems(blueprint: Blueprint) {
  return blueprint.nodes.filter(node => isResourceNode(node) && node.resourceMode !== 'external' && !resourceOwner(blueprint, node.id))
    .map(node => ({ nodeId: node.id, message: `${kindLabels[node.kind]} "${node.title}" needs one Defines owner or must be marked Externally provided.` }))
}

export function resourceState(blueprint: Blueprint) {
  const links = blueprint.connections.filter(link => link.kind === 'defines' || link.kind === 'references')
  const related = new Set(links.map(link => link.sourceId))
  return JSON.stringify([
    blueprint.nodes.filter(node => isResourceNode(node) || related.has(node.id))
      .map(({ id, kind, parentId, title, summary, questions, acceptance, resourceMode }) => ({ id, kind, parentId, title, summary, questions, acceptance, resourceMode })),
    links
  ])
}

export function resourceContracts(blueprint: Blueprint) {
  return blueprint.nodes.filter(node => isResourceNode(node)).map(node => {
    const owner = resourceOwner(blueprint, node.id)
    const consumers = blueprint.connections.filter(link => link.kind === 'references' && link.targetId === node.id)
      .map(link => blueprint.nodes.find(item => item.id === link.sourceId)!)
    return [
      `## ${kindLabels[node.kind]}: ${node.title} [${node.id}]`,
      describeNode(node),
      ...node.questions.filter(item => !item.answer.trim()).map(item => `- Unresolved: ${item.question}`),
      node.resourceMode === 'external' ? 'Provision: Externally provided. No agent may recreate or provision this resource.'
        : owner ? `Defined by: ${owner.title} [${owner.id}]. Creation task: ${executionTaskId(owner)}.`
          : 'Provision: UNASSIGNED. Assign a Defines owner before building.',
      `Referenced by: ${consumers.map(item => `${item.title} [${item.id}]`).join(', ') || 'none'}.`,
      'The defining task owns creation and the shared contract. Referencing tasks reuse its implementation; they must not recreate it.'
    ].join('\n')
  }).join('\n\n')
}
export const hasCurrentAnalysis = (node: MindNode) => !!node.analysis &&
  node.analysis.title === node.title && node.analysis.summary === node.summary && node.analysis.kind === node.kind

export function slug(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'node'
}

export function rootOf(blueprint: Blueprint) {
  const root = blueprint.nodes.find(node => node.parentId === null)
  if (!root) throw new Error('Blueprint has no root node.')
  return root
}

export function childrenOf(blueprint: Blueprint, id: string) {
  return blueprint.nodes.filter(node => node.parentId === id)
}

export function ancestorsOf(blueprint: Blueprint, id: string) {
  const byId = new Map(blueprint.nodes.map(node => [node.id, node]))
  const chain: MindNode[] = []
  let current = byId.get(id)?.parentId
  while (current && chain.length < 100) {
    const node = byId.get(current)
    if (!node) break
    chain.unshift(node)
    current = node.parentId
  }
  return chain
}

export function descendantIds(blueprint: Blueprint, id: string) {
  const result = new Set<string>()
  const visit = (parent: string) => {
    for (const child of childrenOf(blueprint, parent)) if (!result.has(child.id)) { result.add(child.id); visit(child.id) }
  }
  visit(id)
  return result
}

export interface Completeness { answered: number; asked: number; criteria: number; percent: number; ready: boolean }

export function completeness(node: MindNode): Completeness {
  const asked = node.questions.length
  const answered = node.questions.filter(question => question.answer.trim()).length
  const criteria = node.acceptance.filter(item => item.trim()).length
  const reviewedWithoutQuestions = hasCurrentAnalysis(node) && node.analysis?.noFollowUps
  const answerScore = asked ? answered / asked : reviewedWithoutQuestions ? 1 : 0
  const percent = Math.round(100 * (0.15 * (node.summary.trim() ? 1 : 0) + 0.55 * answerScore + 0.3 * (criteria ? 1 : 0)))
  return { answered, asked, criteria, percent, ready: node.kind !== 'unspecified' && (asked > 0 || !!reviewedWithoutQuestions) && answered === asked && (node.kind === 'app' || criteria > 0) }
}

export function blueprintGaps(blueprint: Blueprint) {
  const missingOwners = new Set(resourceProblems(blueprint).map(item => item.nodeId))
  return blueprint.nodes.filter(node => !completeness(node).ready || missingOwners.has(node.id))
}

function describeNode(node: MindNode, depth = 0) {
  const pad = '  '.repeat(depth)
  const lines = [`${pad}- [${kindLabels[node.kind]}] ${node.title}${node.summary.trim() ? ` — ${node.summary.trim()}` : ''}`]
  for (const question of node.questions) if (question.answer.trim()) lines.push(`${pad}  - Q: ${question.question}\n${pad}    A: ${question.answer.trim()}`)
  for (const item of node.acceptance) if (item.trim()) lines.push(`${pad}  - Accept: ${item.trim()}`)
  return lines.join('\n')
}

/** Markdown specification derived from the whole map; every agent receives the same source of truth. */
export function blueprintSpec(blueprint: Blueprint) {
  const out: string[] = []
  const walk = (node: MindNode, depth: number) => {
    out.push(describeNode(node, depth))
    for (const child of childrenOf(blueprint, node.id)) walk(child, depth + 1)
  }
  if (projectTypeOf(blueprint) === 'game') out.push('Project type: game. Scenes, entities and mechanics are game code; assets and audio are shared contracts.', '')
  walk(rootOf(blueprint), 0)
  if (blueprint.connections.length) {
    const title = (id: string) => blueprint.nodes.find(node => node.id === id)!.title
    out.push('', 'Connections:')
    for (const link of blueprint.connections) {
      if (link.kind === 'dependency') out.push(`- ${title(link.targetId)} consumes the output of ${title(link.sourceId)} (build ${title(link.sourceId)} first).`)
      else if (link.kind === 'similar') out.push(`- ${title(link.sourceId)} is similar to ${title(link.targetId)}: reuse behaviour and patterns where appropriate; no build-order dependency.`)
      else out.push(`- ${title(link.sourceId)} [${link.sourceId}] ${link.kind} ${title(link.targetId)} [${link.targetId}].`)
    }
  }
  const resources = resourceContracts(blueprint)
  if (resources) out.push('', 'Shared resource contracts:', resources)
  return out.join('\n')
}

export function nodeContext(blueprint: Blueprint, nodeId: string) {
  const node = blueprint.nodes.find(item => item.id === nodeId)
  if (!node) throw new Error('Node not found in blueprint.')
  const ancestors = ancestorsOf(blueprint, nodeId)
  const siblings = node.parentId ? childrenOf(blueprint, node.parentId).filter(item => item.id !== nodeId) : []
  const children = childrenOf(blueprint, nodeId)
  return [
    `${projectTypeOf(blueprint) === 'game' ? 'Game' : 'Application'}: ${rootOf(blueprint).title}`,
    ancestors.length ? `Path: ${ancestors.map(item => item.title).join(' > ')} > ${node.title}` : '',
    `Focus node: [${kindLabels[node.kind]}] ${node.title}`,
    node.summary.trim() ? `Summary: ${node.summary.trim()}` : '',
    siblings.length ? `Sibling nodes: ${siblings.map(item => `${item.title} (${kindLabels[item.kind]})`).join(', ')}` : '',
    children.length ? `Child nodes: ${children.map(item => `${item.title} (${kindLabels[item.kind]})`).join(', ')}` : '',
    '',
    'Whole blueprint so far:',
    blueprintSpec(blueprint)
  ].filter(line => line !== '').join('\n')
}

/**
 * Turns the specification graph into an execution graph: one coordinator foundation task, one sub-agent per
 * buildable node (data before the features and screens that use it, parents before children; in games, entities
 * before the mechanics and scenes that use them, and mechanics before scenes), and a final
 * coordinator integration pass that reconciles seams between agents.
 */
export function planBuild(blueprint: Blueprint): BuildTask[] {
  blueprint = blueprintSchema.parse(blueprint)
  const root = rootOf(blueprint)
  const task = (nodeId: string, title: string, role: BuildTask['role'], dependsOn: string[]): BuildTask =>
    ({ id: role === 'coordinator' ? `coordinator-${nodeId}` : `agent-${nodeId}`, nodeId, title, role, dependsOn, status: 'waiting', log: '' })
  const foundation = task(root.id, `Foundation: ${root.title}`, 'coordinator', [])
  foundation.id = 'foundation'
  const buildable = blueprint.nodes.filter(isBuildable)
  const buildableIds = new Set(buildable.map(node => node.id))
  const dataTasks = buildable.filter(node => node.kind === 'data').map(node => `agent-${node.id}`)
  const dependencies = buildDependencies(blueprint)
  const agents = buildable.map(node => task(node.id, `${kindLabels[node.kind]}: ${node.title}`, 'agent',
    [...dependencies.get(`agent-${node.id}`)!]))
  const byId = new Map(agents.map(item => [item.id, item]))
  const reaches = (from: string, target: string, seen = new Set<string>()): boolean => {
    if (from === target) return true
    if (seen.has(from)) return false
    seen.add(from)
    return byId.get(from)?.dependsOn.some(dep => reaches(dep, target, seen)) ?? false
  }
  // Explicit input/output dependencies take precedence over inferred data/parent ordering.
  for (const node of buildable) {
    const current = byId.get(`agent-${node.id}`)!
    const isData = node.kind === 'data'
    const parent = ancestorsOf(blueprint, node.id).reverse().find(item => buildableIds.has(item.id) && (item.kind === 'data') === isData)
    // Game ordering never makes a node wait for its own descendants; parent-before-child ordering wins there.
    const gameInputs = buildable.filter(other => gameInputKinds[node.kind]?.includes(other.kind) && !ancestorsOf(blueprint, other.id).some(item => item.id === node.id))
    const inferred = [...(parent ? [`agent-${parent.id}`] : []), ...(isData ? [] : dataTasks), ...gameInputs.map(other => `agent-${other.id}`)]
    for (const dep of inferred) if (!current.dependsOn.includes(dep) && !reaches(dep, current.id)) current.dependsOn.push(dep)
  }
  const integrate = task(root.id, 'Integrate & verify', 'coordinator', agents.length ? agents.map(item => item.id) : ['foundation'])
  integrate.id = 'integrate'
  return [foundation, ...agents, integrate]
}

/**
 * Plans a retry of an unfinished run against the current (possibly edited) blueprint. Tasks that finished in the
 * previous run keep their result and are not run again; failed, skipped, cancelled and newly planned tasks run.
 * Dependencies always come from the new plan, so a re-run task's dependants wait for it again.
 */
export function retryTasks(planned: BuildTask[], previous: BuildTask[]): BuildTask[] {
  const earlier = new Map(previous.map(item => [item.id, item]))
  return planned.map(task => {
    const done = earlier.get(task.id)
    if (done?.status !== 'done' || done.role !== task.role || done.nodeId !== task.nodeId) return task
    const { startedAt, finishedAt, attempts, verification, resolvedConflicts, baseCommit, changes } = done
    return { ...task, status: 'done', startedAt, finishedAt, attempts, verification, resolvedConflicts, baseCommit, changes, log: `Kept from the previous run; not run again.\n\n${done.log}`.slice(-120_000) }
  })
}

export function runnableTasks(tasks: BuildTask[]) {
  const status = new Map(tasks.map(item => [item.id, item.status]))
  return tasks.filter(item => item.status === 'waiting' && item.dependsOn.every(dep => (status.get(dep) ?? 'done') === 'done'))
}

/** Tasks whose dependencies failed, clashed or were cancelled can never run. */
export function blockedTasks(tasks: BuildTask[]) {
  const status = new Map(tasks.map(item => [item.id, item.status]))
  return tasks.filter(item => item.status === 'waiting' && item.dependsOn.some(dep => ['failed', 'conflict', 'cancelled', 'skipped'].includes(status.get(dep) ?? '')))
}

/** One line for a finished run, counting failures and merge conflicts separately. */
export function runOutcome(run: Pick<BuildRun, 'status' | 'tasks'>) {
  const count = (...statuses: BuildTask['status'][]) => run.tasks.filter(task => statuses.includes(task.status)).length
  if (run.status === 'done') return `All ${run.tasks.length} tasks finished. Check BUILD_REPORT.md for how each node meets its criteria.`
  const failed = count('failed'), clashed = count('conflict'), notRun = count('skipped', 'cancelled')
  const parts = [`${failed} failed`, ...(clashed ? [`${clashed} with merge conflicts`] : []), `${notRun} not run`]
  const next = run.status !== 'failed' ? 'Retry to continue where it stopped.'
    : clashed && !failed ? 'Retry to re-run the clashing nodes on top of the merged project.'
      : clashed ? 'Edit the failed nodes, then retry; clashing nodes re-run on top of the merged project.'
        : 'Edit the failed nodes, then retry.'
  return `Build ${run.status}: ${parts.join(', ')}. ${next}`
}

export interface CheckSummary { status: Verification['status'] | 'repairing'; label: string; detail: string; commands: string[] }

const repairs = (count: number) => `${count} repair${count === 1 ? '' : 's'}`

/**
 * Plain-language summary of a task's latest project check for the Build view. Only `passed` claims the code works;
 * a skipped check (Local models) is never presented as a pass. Undefined when the task has not been checked.
 */
export function checkSummary(task: BuildTask): CheckSummary | undefined {
  const check = task.verification
  if (!check) return undefined
  const repaired = Math.max(0, (task.attempts ?? 1) - 1)
  const base = { detail: check.detail, commands: check.commands }
  if (task.status === 'running' && check.status === 'failed') return { ...base, status: 'repairing', label: `Check failed · repair ${repaired} running` }
  switch (check.status) {
    case 'passed': return { ...base, status: 'passed', label: repaired ? `Check passed after ${repairs(repaired)}` : 'Check passed' }
    case 'failed': return { ...base, status: 'failed', label: repaired ? `Check failed after ${repairs(repaired)}` : 'Check failed' }
    case 'error': return { ...base, status: 'error', label: 'Check could not run' }
    case 'skipped': return { ...base, status: 'skipped', label: 'Check skipped' }
  }
}
