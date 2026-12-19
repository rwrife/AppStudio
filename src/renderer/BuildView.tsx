import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Ban, Bot, CircleAlert, GitMerge, CircleCheck, CircleSlash, Clock, ExternalLink, FolderOpen, Hammer, LoaderCircle, Play, RotateCcw, Settings2, Square, TriangleAlert } from 'lucide-react'
import { checkSummary, contextKinds, planBuild, resourceProblems, runOutcome, type CheckSummary } from '../shared/plan'
import { projectIsActive, type Blueprint, type BuildRun, type BuildTask, type MindNode, type ProjectAction, type ProjectActivity, type ProviderInfo, type ProviderSettings, type TaskDiff } from '../shared/types'
import { errorText } from './App'

export type TaskView = 'output' | 'changes'

const fileStatus: Record<string, string> = { A: 'Added', M: 'Modified', D: 'Deleted', T: 'Type changed' }

function patchLine(line: string) {
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) return 'diff-file'
  if (line.startsWith('@@')) return 'diff-hunk'
  if (line.startsWith('+')) return 'diff-add'
  if (line.startsWith('-')) return 'diff-del'
  return undefined
}

/** The code the selected task produced: what it merged into the project, or its unmerged branch. */
function TaskChanges({ task }: { task: BuildTask }) {
  const key = `${task.id}|${task.status}|${task.finishedAt ?? ''}`
  const ready = task.status !== 'waiting' && task.status !== 'running'
  const [loaded, setLoaded] = useState<{ key: string; diff?: TaskDiff; error?: string }>()
  useEffect(() => {
    if (!ready) return
    let live = true
    window.studio.taskDiff(task.id).then(diff => { if (live) setLoaded({ key, diff }) }, reason => { if (live) setLoaded({ key, error: errorText(reason) }) })
    return () => { live = false }
  }, [key, ready, task.id])
  if (!ready) return <p className="diff-note">{task.status === 'running' ? 'Changes appear here once this task finishes.' : 'This task has not run yet.'}</p>
  if (loaded?.key !== key) return <p className="diff-note"><LoaderCircle size={12} className="spin" />Loading changes…</p>
  if (loaded.error || !loaded.diff) return <p className="diff-note error" role="status"><CircleAlert size={12} />{loaded.error}</p>
  const { diff } = loaded
  return <>
    <div className={`check-strip diff-summary ${diff.merged ? 'merged' : 'unmerged'}`} role="status">
      {diff.merged ? <CircleCheck size={11} /> : <TriangleAlert size={11} />}
      <div><strong>{diff.merged ? 'Merged into the project' : 'Not merged · branch kept for review'} · {diff.files.length} {diff.files.length === 1 ? 'file' : 'files'}</strong>
        <p>{diff.merged ? 'Exactly what this task added to the project.' : `What this task did on ${diff.to}. None of it is in the project.`}</p></div>
    </div>
    {diff.files.length > 0 && <ul className="diff-files" aria-label="Changed files">{diff.files.map(file => <li key={file.path}>
      <b className={`diff-status s-${file.status}`} title={fileStatus[file.status] ?? file.status}>{file.status}</b><code>{file.path}</code>
      {file.additions === undefined ? <span className="diff-count">binary</span> : <span className="diff-count"><ins>+{file.additions}</ins> <del>−{file.deletions}</del></span>}
    </li>)}</ul>}
    <pre className="diff-patch" aria-label="Diff">{diff.patch ? diff.patch.split('\n').map((line, index) => <span key={index} className={patchLine(line)}>{line}{'\n'}</span>) : 'No files changed.'}</pre>
    {diff.truncated && <p className="diff-note">The diff is cut at 200,000 characters. The file list above is complete; open the output folder for the rest.</p>}
  </>
}

const taskIcons: Record<BuildTask['status'], ReactNode> = {
  waiting: <Clock size={14} />, running: <LoaderCircle size={14} className="spin" />, done: <CircleCheck size={14} />,
  failed: <CircleAlert size={14} />, conflict: <GitMerge size={14} />, cancelled: <Ban size={14} />, skipped: <Ban size={14} />
}
const checkIcons: Record<CheckSummary['status'], ReactNode> = {
  passed: <CircleCheck size={11} />, failed: <CircleAlert size={11} />, error: <TriangleAlert size={11} />,
  skipped: <CircleSlash size={11} />, repairing: <LoaderCircle size={11} className="spin" />
}

function CheckLine({ task }: { task: BuildTask }) {
  const check = checkSummary(task)
  if (!check) return null
  return <small className={`task-check ${check.status}`}>{checkIcons[check.status]}{check.label}</small>
}

const taskLabels: Record<BuildTask['status'], string> = { waiting: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed', conflict: 'Merge conflict', cancelled: 'Cancelled', skipped: 'Skipped' }

function duration(task: BuildTask) {
  if (!task.startedAt) return ''
  const seconds = Math.round(((task.finishedAt ? Date.parse(task.finishedAt) : Date.now()) - Date.parse(task.startedAt)) / 1000)
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

export function BuildCenter({ blueprint, run, projectActivity, selectedId, onSelect, taskView, onTaskView }: { blueprint?: Blueprint; run?: BuildRun; projectActivity?: ProjectActivity; selectedId?: string; onSelect: (id: string) => void; taskView: TaskView; onTaskView: (view: TaskView) => void }) {
  const tasks = useMemo(() => run?.tasks ?? (blueprint ? planBuild(blueprint) : []), [run, blueprint])
  const selected = tasks.find(task => task.id === selectedId) ?? tasks.find(task => task.status === 'running') ?? tasks.find(task => task.status === 'failed' || task.status === 'conflict') ?? tasks[0]
  const logRef = useRef<HTMLPreElement>(null)
  useEffect(() => { const log = logRef.current; if (log) log.scrollTop = log.scrollHeight }, [selected?.log, taskView])
  const phases = [
    { label: 'COORDINATOR', items: tasks.filter(task => task.id === 'foundation') },
    { label: 'NODE SUB-AGENTS', items: tasks.filter(task => task.role === 'agent') },
    { label: 'COORDINATOR', items: tasks.filter(task => task.id === 'integrate') }
  ]
  const titleOf = (id: string) => tasks.find(task => task.id === id)?.title.replace(/^[^:]+: /, '') ?? id

  return <section className="center-panel">
    <div className="scene-heading">
      <div><span className="section-kicker">{run ? 'BUILD RUN' : '03 / BUILD PLAN'}</span><h2>{blueprint?.name ?? 'No blueprint open'}{run && <span className={`file-tag run-${run.status}`}>{run.status.toUpperCase()}</span>}</h2></div>
      {run && <small className="run-meta">{run.provider} · {run.model || (run.provider === 'local' ? 'first loaded model' : 'CLI default model')} · {run.outputDir}</small>}
    </div>
    {!blueprint ? <div className="viewport"><div className="empty-viewport"><h2>Nothing to build yet.</h2><p>Create a blueprint first.</p></div></div> : <>
      {!run && <p className="plan-note">The coordinator lays the foundation, code-output nodes build in dependency order, then the coordinator integrates and verifies. Input/output links and resource ownership take priority over default data-first and parent-first ordering. Defines assigns a resource's creator; References waits for it. Similarity adds no dependencies.</p>}
      <p className="plan-note">{blueprint.nodes.filter(node => contextKinds.includes(node.kind)).length} instruction-only nodes go to <b>AGENTS.md</b> for current and future tasks. UX design, architecture, business rules, constraints and game design do not run coding sub-agents.</p>
      {projectActivity && <ProjectOutput activity={projectActivity} />}
      {blueprint.nodes.some(node => node.kind === 'resource') && <p className="plan-note">Resource contracts also go to <b>AGENTS.md</b>, without separate agents. App/Architecture owners create resources in foundation; code-output owners create them in their own tasks. External resources are not provisioned or verified by App Studio.</p>}
      <div className="phases">
        {phases.map((phase, index) => <div key={index} className="phase">
          <span className="section-kicker">{String(index + 1).padStart(2, '0')} · {phase.label}<span className="count">{phase.items.length}</span></span>
          <div className="task-grid">
            {phase.items.map(task => <button key={task.id} className={`task-card ${task.status} ${task.id === selected?.id ? 'selected' : ''}`} onClick={() => onSelect(task.id)}>
              <span className="task-top">{task.role === 'agent' ? <Bot size={13} /> : <Hammer size={13} />}<em>{taskLabels[task.status]}</em>{taskIcons[task.status]}</span>
              <strong>{task.title}</strong>
              <small>{task.dependsOn.length ? `after ${task.dependsOn.map(titleOf).slice(0, 3).join(', ')}${task.dependsOn.length > 3 ? ` +${task.dependsOn.length - 3}` : ''}` : 'starts first'}</small>
              <CheckLine task={task} />
              {task.status === 'conflict' && !!task.conflicts?.length && <small className="task-conflict"><GitMerge size={11} />Clashes in {task.conflicts.length === 1 ? task.conflicts[0] : `${task.conflicts.length} files`}</small>}
              {task.status !== 'conflict' && !!task.resolvedConflicts?.length && <small className="task-resolved"><GitMerge size={11} />Resolved clash in {task.resolvedConflicts.length === 1 ? task.resolvedConflicts[0] : `${task.resolvedConflicts.length} files`}</small>}
              {task.startedAt && <small className="task-time">{duration(task)}</small>}
            </button>)}
            {!phase.items.length && <p className="fine-print">No buildable nodes yet — add features, screens, data or integrations.</p>}
          </div>
        </div>)}
      </div>
      {selected && <div className="log-panel agent-log">
        <div className="log-heading">
          <div className="log-tabs" role="tablist" aria-label="Task details">
            {(['output', 'changes'] as const).map(view => <button key={view} role="tab" aria-selected={taskView === view} className={taskView === view ? 'active' : ''} onClick={() => onTaskView(view)}>{view === 'output' ? 'Agent output' : 'Changes'}</button>)}
          </div>
          <strong>{selected.title}</strong>{selected.error && <span className="log-error"><CircleAlert size={12} />{selected.error.split('\n')[0]}</span>}</div>
        {(() => {
          const check = checkSummary(selected)
          return check && <div className={`check-strip ${check.status}`} role="status">
            {checkIcons[check.status]}
            <div><strong>{check.label}</strong><p>{check.detail}{check.status === 'skipped' ? ' The code was not run, so it is not proven to work.' : ''}</p>
              {check.commands.length > 0 && <code>{check.commands.join(' → ')}</code>}</div>
          </div>
        })()}
        {selected.status === 'conflict' && !!selected.conflicts?.length && <div className="check-strip conflict" role="status">
          <GitMerge size={11} />
          <div><strong>Merge conflict · not merged</strong><p>This node's agent finished, but its changes clash with work already merged into the project, so App Studio did not merge them. Its branch is kept for review. Retry re-runs this node on top of the merged project.</p>
            <ul className="conflict-files" aria-label="Conflicting files">{selected.conflicts.map(file => <li key={file}><code>{file}</code></li>)}</ul></div>
        </div>}
        {selected.status !== 'conflict' && !!selected.resolvedConflicts?.length && <div className="check-strip resolved" role="status">
          <GitMerge size={11} />
          <div><strong>Clash resolved by the agent</strong><p>This node's changes clashed with work already merged into the project. Its agent resolved the conflict in its own worktree, and App Studio merged the work only once no conflict markers remained and the project check did not fail.</p>
            <ul className="conflict-files" aria-label="Resolved files">{selected.resolvedConflicts.map(file => <li key={file}><code>{file}</code></li>)}</ul></div>
        </div>}
        {taskView === 'changes' ? <TaskChanges task={selected} /> : <pre ref={logRef}>{selected.log || selected.error || (run ? 'Waiting to start…' : 'Output appears here once the build starts.')}{selected.error && selected.log ? `\n\n${selected.error}` : ''}</pre>}
      </div>}
    </>}
  </section>
}

function ProjectOutput({ activity }: { activity: ProjectActivity }) {
  const log = useRef<HTMLPreElement>(null)
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight }, [activity.log])
  return <section className="log-panel project-log" aria-label="Project output">
    <div className="log-heading">
      <span className="section-kicker">PROJECT OUTPUT</span>
      <strong>{activity.action === 'build' ? 'Build project' : 'Run app'} · {activity.status}</strong>
      {projectIsActive(activity) && <LoaderCircle size={14} className="spin" />}
      {activity.status === 'failed' && <span className="log-error"><CircleAlert size={14} />Failed</span>}
      {activity.status === 'done' && <CircleCheck size={14} />}
    </div>
    <pre ref={log}>{activity.log || 'Preparing the project agent...'}{activity.error ? `\n${activity.error}` : ''}</pre>
  </section>
}

interface PanelProps {
  disabled?: boolean
  blueprint?: Blueprint
  run?: BuildRun
  settings?: ProviderSettings
  provider?: ProviderInfo
  gaps: MindNode[]
  onJump: (id: string) => void
  onError: (message?: string) => void
  onOpenSettings: () => void
  projectActivity?: ProjectActivity
  onProjectAction: (action: ProjectAction) => void
  onStopProject: () => void
  onOpenProject: () => void
}

export function BuildPanel({ blueprint, run, settings, provider, gaps, disabled, onJump, onError, onOpenSettings, projectActivity, onProjectAction, onStopProject, onOpenProject }: PanelProps) {
  const [allowGaps, setAllowGaps] = useState(false)
  const [starting, setStarting] = useState(false)
  if (!blueprint || !settings) return <div><span className="section-kicker">04 / BUILD</span><h2>Build with agents</h2><p className="panel-description">Open a blueprint to plan its build.</p></div>
  const mine = run?.blueprintId === blueprint.id ? run : undefined
  const busyElsewhere = run?.status === 'running' && run.blueprintId !== blueprint.id
  const running = mine?.status === 'running'
  const tasks = mine?.tasks ?? []
  const done = tasks.filter(task => task.status === 'done').length
  const model = settings.selectedModel[settings.provider]
  const problems = resourceProblems(blueprint)
  const projectBusy = projectIsActive(projectActivity)
  const myProject = projectActivity?.blueprintId === blueprint.id ? projectActivity : undefined
  const hasOutput = !!blueprint.outputDir
  const canStart = !disabled && !projectBusy && !running && !busyElsewhere && !starting && !!provider?.installed && (!gaps.length || allowGaps) && !problems.length
  const canExecute = hasOutput && !disabled && !projectBusy && !running && !busyElsewhere && !starting && settings.provider !== 'local' && !!provider?.installed

  const canRetry = mine?.status === 'failed' || mine?.status === 'cancelled'

  async function start(retryFailed = false) {
    setStarting(true); onError(undefined)
    try { await window.studio.startBuild(blueprint!.id, { retryFailed }) } catch (reason) { onError(errorText(reason)) } finally { setStarting(false) }
  }

  return <div>
    <span className="section-kicker">04 / BUILD</span>
    <h2>Build with agents</h2>
    <p className="panel-description">A coordinator runs one sub-agent per code-output node using your selected model. Instruction-only nodes guide those agents and future tasks through AGENTS.md.</p>

    <section className="project-actions" aria-label="Generated application">
      <span className="section-kicker">GENERATED APPLICATION</span>
      <p className="panel-description">Build compiles the existing project. Run launches it. Your CLI agent inspects the project and chooses the commands for its stack.</p>
      <div className="project-buttons">
        <button className="secondary" disabled={!canExecute} onClick={() => onProjectAction('build')}><Hammer size={14} />Build project</button>
        <button className={hasOutput ? 'primary' : 'secondary'} disabled={!canExecute} onClick={() => onProjectAction('run')}><Play size={14} />Run app</button>
      </div>
      {!hasOutput && <p className="fine-print">Generate the project first to build and run it here.</p>}
      {settings.provider === 'local' ? <p className="fine-print">Choose a CLI provider in Model & agents to build or run code. Local-model agents have no command tools.</p> :
        <p className="fine-print">These actions execute project code and may install project dependencies with your account's permissions. Review generated files first. Stop terminates the managed process; closing App Studio stops it too.</p>}
      {projectBusy && <div className="job-progress">
        <LoaderCircle size={14} className="spin" /><div><strong>{myProject ? `${myProject.action === 'build' ? 'Build project' : 'Run app'}: ${myProject.status}` : 'Another project action is active'}</strong></div>
        <button disabled={disabled || projectActivity?.status === 'stopping'} onClick={onStopProject}><Square size={11} />Stop project</button>
      </div>}
      {myProject?.error && <div className={`banner ${myProject.status === 'failed' ? 'error' : 'warning'}`} role="status"><CircleAlert size={14} /><span>{myProject.error}</span></div>}
      {myProject?.status === 'done' && <div className="banner success"><CircleCheck size={14} /><span>{myProject.action === 'build' ? 'Project build completed.' : 'Application process exited successfully.'}</span></div>}
      {myProject?.status === 'running' && myProject.url && <button className="secondary full spaced" disabled={disabled} onClick={onOpenProject}><ExternalLink size={14} />Open running app</button>}
      {myProject?.action === 'run' && myProject.status === 'running' && <p className="fine-print">You can add and edit nodes in Blueprint while the app runs. Stop project before rebuilding with agents.</p>}
    </section>

    <label className="field-label">Model<span>{provider?.subscription}</span></label>
    <button className="model-chip" disabled={disabled} onClick={onOpenSettings}><span className="tiny-dot" /><span><strong>{provider?.label ?? 'No provider'}</strong><small>{model || (settings.provider === 'local' ? (provider?.serverModels?.[0] ?? 'first loaded model') : 'CLI default model')} · {settings.maxParallelAgents} agents at once</small></span><Settings2 size={14} /></button>
    {provider && !provider.installed && <div className="setup-warning"><TriangleAlert size={14} /><span>{settings.provider === 'local' ? 'No local model server found.' : `${provider.label} CLI not found.`}<small>{provider.installHint}</small></span></div>}

    <label className="field-label">Output folder<span>agents write here</span></label>
    <div className="path-field">
      <input readOnly value={blueprint.outputDir || 'Documents\\App Studio\\…'} title={blueprint.outputDir} />
      <button title="Choose output folder" aria-label="Choose output folder" disabled={running || projectBusy || disabled} onClick={() => window.studio.chooseOutputDir(blueprint.id).catch(reason => onError(errorText(reason)))}><FolderOpen size={14} /></button>
    </div>

    {gaps.length > 0 && <div className="warnings">
      <strong><TriangleAlert size={12} />{gaps.length} node{gaps.length === 1 ? '' : 's'} still need detail</strong>
      <p>Agents guess wherever the map is silent. Answer the questions first for better results.</p>
      <div className="gap-links">{gaps.slice(0, 6).map(node => <button key={node.id} onClick={() => onJump(node.id)}>{node.title}</button>)}</div>
      <label className="checkbox"><input type="checkbox" checked={allowGaps} onChange={event => setAllowGaps(event.target.checked)} />Build anyway</label>
    </div>}
    {!!problems.length && <div className="banner error" role="alert">
      <CircleAlert size={14} /><div><strong>Resource ownership is incomplete</strong>
        <p>Assign a Defines owner or mark each resource Externally provided. Build anyway cannot bypass this.</p>
        <div className="gap-links">{problems.map(item => <button key={item.nodeId} onClick={() => onJump(item.nodeId)}>{blueprint.nodes.find(node => node.id === item.nodeId)?.title}</button>)}</div>
      </div>
    </div>}

    {running ? <div className="job-progress">
      <LoaderCircle size={16} className="spin" />
      <div><strong>BUILDING</strong><p>{done} of {tasks.length} tasks done · {tasks.filter(task => task.status === 'running').length} running</p><div className="progress-track"><span style={{ width: `${tasks.length ? (100 * done) / tasks.length : 0}%` }} /></div></div>
      <button onClick={() => void window.studio.cancelBuild()}><Square size={11} />Stop</button>
    </div> : <>
      {canRetry && <button className="secondary full" disabled={!canStart} onClick={() => void start(true)}><RotateCcw size={15} />Retry failed tasks</button>}
      <button className={`${hasOutput ? 'secondary' : 'primary'} full${canRetry ? ' spaced' : ''}`} disabled={!canStart} onClick={() => void start()}>
        {starting ? <LoaderCircle size={15} className="spin" /> : <Play size={15} />}{mine || hasOutput ? 'Rebuild with agents' : 'Start build'}
      </button>
    </>}
    {canRetry && <p className="fine-print">Retry failed tasks keeps tasks that finished and re-runs the rest with your current mind map, so edit failed nodes first. Rebuild with agents runs everything again.</p>}
    {busyElsewhere && <p className="fine-print">Another blueprint is building. Wait for it to finish or stop it.</p>}
    {settings.provider !== 'local' && <p className="fine-print">Agents may create files and run commands (for example npm install) inside the output folder without asking. Review the result before running it elsewhere.</p>}
    {settings.provider === 'local' && <p className="fine-print">Local agents can list, read and write files inside the output folder only. They cannot run commands, so install dependencies and run tests yourself.</p>}

    {mine && !running && <div className={`banner ${mine.status === 'done' ? 'success' : 'error'}`}>
      {mine.status === 'done' ? <CircleCheck size={14} /> : <CircleAlert size={14} />}
      <span>{runOutcome(mine)}</span>
    </div>}
    <button className="secondary full spaced" onClick={() => window.studio.revealOutput(blueprint.id).catch(reason => onError(errorText(reason)))}><FolderOpen size={14} />Open output folder</button>
  </div>
}
