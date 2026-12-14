import type { BuildTask, Verification } from '../shared/types'

export const defaultRepairAttempts = 2

/**
 * Agents share one output folder, so a verification must not run while another agent is writing.
 * Writers run concurrently; an exclusive check waits for current writers to finish and holds new ones back.
 */
export class WriteGate {
  private writers = 0
  private pending = 0
  private queue: Promise<unknown> = Promise.resolve()
  private waiters: (() => void)[] = []

  private notify() {
    const waiters = this.waiters
    this.waiters = []
    for (const wake of waiters) wake()
  }

  private async until(ready: () => boolean) {
    while (!ready()) await new Promise<void>(wake => this.waiters.push(wake))
  }

  async write<T>(work: () => Promise<T>) {
    await this.until(() => this.pending === 0)
    this.writers++
    try { return await work() } finally { this.writers--; this.notify() }
  }

  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.queue.then(async () => {
      this.pending++
      try {
        await this.until(() => this.writers === 0)
        return await work()
      } finally { this.pending--; this.notify() }
    })
    this.queue = turn.catch(() => {})
    return turn
  }
}

export interface RepairRequest {
  task: BuildTask
  prompt: string
  /** Builds the follow-up prompt from the failed check. The verification output is data for the agent, never a command. */
  repairPrompt: (verification: Verification, attempt: number) => string
  runAgent: (prompt: string) => Promise<string>
  verify: () => Promise<Verification>
  /** Needed only when agents share one folder. An agent in its own worktree has nothing to wait for. */
  gate?: WriteGate
  maxRepairs?: number
  log: (text: string) => void
}

/**
 * Runs a node agent, checks its work and sends failures back for repair. Resolves only when the work is accepted:
 * verification passed, or was skipped because the provider cannot run commands. Otherwise it throws.
 */
export async function buildWithRepair({ task, prompt, repairPrompt, runAgent, verify, gate, maxRepairs = defaultRepairAttempts, log }: RepairRequest) {
  let next = prompt
  for (let attempt = 1; ; attempt++) {
    task.attempts = attempt
    if (attempt > 1) log(`\nRepair attempt ${attempt - 1} of ${maxRepairs}...\n`)
    const summary = gate ? await gate.write(() => runAgent(next)) : await runAgent(next)
    log(`\nChecking the project build and tests...\n`)
    const verification = gate ? await gate.exclusive(verify) : await verify()
    task.verification = verification
    if (verification.status === 'passed' || verification.status === 'skipped') return summary
    if (verification.status === 'error') throw new Error(verification.detail)
    if (attempt > maxRepairs) throw new Error(`${verification.detail} Still failing after ${maxRepairs} repair attempt${maxRepairs === 1 ? '' : 's'}.`)
    next = repairPrompt(verification, attempt)
  }
}
