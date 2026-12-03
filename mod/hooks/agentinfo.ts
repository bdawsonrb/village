import type { AgentInfo, AgentStatus } from 'claude-code'

type Given = Pick<AgentInfo, 'id' | 'description' | 'type' | 'status'> & Partial<AgentInfo>

const TASK_STATUS: Record<AgentStatus, AgentInfo['taskStatus']> = {
  pending: 'pending',
  running: 'running',
  waiting: 'running',
  idle: 'running',
  completed: 'completed',
  failed: 'failed',
  killed: 'killed',
}

// A roster entry as the engine lists it, for tests that set only the fields the mod reads.
// The kind and task status follow the entry's own teammate id and status unless given.
export const agentInfo = (given: Given): AgentInfo => ({
  kind: given.teammateId ? 'in_process_teammate' : 'local_agent',
  taskStatus: TASK_STATUS[given.status],
  label: '',
  startTime: 0,
  cwd: '/',
  tokenCount: 0,
  tokenSamples: [],
  hasRow: false,
  ...given,
})
