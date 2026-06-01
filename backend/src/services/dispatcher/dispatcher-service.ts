// Dispatcher service — public API for the D-dispatcher module

export {
  startDispatcher,
  stopDispatcher,
  pauseDispatcher,
  resumeDispatcher,
  runOnce,
  getDispatcherStatus,
  getDispatcherConfig,
  subscribeDispatcher,
} from './dispatcher-loop';

export {
  getRecentEvents,
  getEventsFromDb,
  getEventsByRunId,
  clearRingBuffer,
  emitDispatcherEvent,
  setBroadcastCallback,
} from './dispatcher-events';

export {
  getLockState,
  checkLockInDb,
} from './dispatcher-lock';

export {
  captureQueueSnapshot,
  formatQueueSnapshot,
} from './queue-snapshot-service';

export {
  getGitHubApiStats,
  isRateLimitLow,
  getRateLimitResetSeconds,
} from './github-api-monitor';

export {
  getRuns,
  getRun,
  getRunCycles,
  getRecentRun,
} from './dispatcher-runs';

export type {
  DispatcherStatus,
  DispatcherConfig,
  DispatcherStatusSnapshot,
  DispatcherEvent,
  DispatcherEventLevel,
  DispatcherEventCategory,
  CycleResult,
  CycleAction,
  QueueSnapshot,
} from './dispatcher-types';

export type {
  DispatcherRunRecord,
  DispatcherCycleRecord,
} from './dispatcher-types';
