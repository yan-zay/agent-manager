// Dispatcher types for V2 D-dispatcher service

export type DispatcherStatus = 'stopped' | 'starting' | 'running' | 'paused' | 'error';
export type DispatcherEventLevel = 'debug' | 'info' | 'event' | 'warn' | 'error';
export type DispatcherEventCategory =
  | 'lifecycle'
  | 'github-sync'
  | 'label-sync'
  | 'claim-recovery'
  | 'changes-recovery'
  | 'merge-sync'
  | 'worker-supervisor'
  | 'queue'
  | 'lock'
  | 'error'
  | 'stuck-issue'
  | 'worker-health';

export interface DispatcherEvent {
  id?: number;
  runId?: string;
  projectId: string;
  level: DispatcherEventLevel;
  category: DispatcherEventCategory;
  message: string;
  payload?: Record<string, unknown>;
  createdAt: string;
}

export interface DispatcherRunRecord {
  id: number;
  run_id: string;
  project_id: string;
  status: 'running' | 'stopped' | 'failed';
  started_at: string;
  stopped_at: string | null;
  duration_ms: number | null;
  cycle_count: number;
  action_count: number;
  error_count: number;
  stopped_by: string | null;
  stop_reason: string | null;
  dry_run: number; // 1=dry-run, 0=real
  created_at: string;
}

export interface DispatcherCycleRecord {
  id: number;
  run_id: string;
  cycle_index: number;
  started_at: string;
  duration_ms: number | null;
  actions_taken: number;
  errors: number;
  queue_snapshot: unknown;
  error_details: unknown;
}

export interface DispatcherConfig {
  projectId: string;
  intervalSeconds: number;
  dryRun: boolean;
  autoStart: boolean;
  maxDevWorkers: number;
  maxReviewWorkers: number;
}

export interface DispatcherStatusSnapshot {
  status: DispatcherStatus;
  runId: string | null;
  projectId: string | null;
  startedAt: string | null;
  heartbeatAt: string | null;
  cycleCount: number;
  lastCycleDurationMs: number | null;
  lockHeld: boolean;
  lockOwner: string | null;
  error?: string;
}

export interface QueueSnapshot {
  projectId: string;
  states: Record<string, number>;
  expiredClaims: number;
  capturedAt: string;
}

export interface CycleResult {
  cycleNumber: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  actions: CycleAction[];
  errors: string[];
  queueSnapshot: QueueSnapshot;
}

export interface CycleAction {
  category: DispatcherEventCategory;
  action: string;
  issueId?: number;
  issueNumber?: number;
  fromState?: string;
  toState?: string;
  detail?: string;
}

export interface IssueRow {
  id: number;
  project_id: string;
  project_name: string;
  github_repo: string;
  github_issue_number: number;
  github_issue_url: string;
  github_title: string;
  github_state: string;
  github_labels_json: string | null;
  github_assignees_json: string | null;
  github_updated_at: string | null;
  workflow_state: string;
  issue_type: string | null;
  priority: string | null;
  risk_level: string | null;
  claimed_by: string | null;
  claimed_by_role: string | null;
  claim_token: string | null;
  claim_expires_at: string | null;
  claim_heartbeat_at: string | null;
  current_pr_number: number | null;
  current_pr_url: string | null;
  base_branch: string | null;
  work_branch: string | null;
  allowed_paths_json: string | null;
  forbidden_paths_json: string | null;
  conflict_group: string | null;
  metadata_json: string | null;
  attempt_count: number;
  max_attempts: number;
  review_result: string | null;
  result: string | null;
  result_summary: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}
