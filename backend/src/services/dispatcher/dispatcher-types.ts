// Dispatcher types for V2 D-dispatcher service

export type DispatcherStatus = 'stopped' | 'running' | 'paused' | 'error';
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
  | 'error';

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

export interface DispatcherRun {
  id?: number;
  runId: string;
  projectId: string;
  status: DispatcherStatus;
  startedAt: string;
  stoppedAt?: string;
  heartbeatAt?: string;
  ownerPid: number;
  ownerHost: string;
  configJson?: Record<string, unknown>;
  lastError?: string;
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
