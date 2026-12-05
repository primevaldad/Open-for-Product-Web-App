import type {
  Activity,
  Discussion,
  FundryFundingGoal,
  HydratedProject,
  JesterInsight,
  Post,
  Project,
  QueenAction,
  Task,
} from '@/lib/types';

export const STALLED_IN_PROGRESS_DAYS = 7;
export const STALLED_TODO_DAYS = 14;
export const MOMENTUM_QUIET_DAYS = 14;
export const MIN_PROJECT_AGE_FOR_MOMENTUM_DAYS = 7;

export interface JesterScanInput {
  project: Pick<Project | HydratedProject, 'id' | 'name' | 'status' | 'mission' | 'currentFocus' | 'createdAt' | 'team'>;
  tasks: Task[];
  posts: Post[];
  discussions: Discussion[];
  fundingGoals: FundryFundingGoal[];
  pendingQueenActions: QueenAction[];
  activities: Activity[];
}

export interface JesterInsightCandidate {
  kind: JesterInsight['kind'];
  title: string;
  summary: string;
  evidence: Record<string, any>;
  severity: JesterInsight['severity'];
  fingerprint: string;
}

export interface JesterScanMetrics {
  openTasks: number;
  completedTasks: number;
  stalledTasks: number;
  blockedTasks: number;
  unassignedTasks: number;
  idleFundedGoals: number;
  pendingQueenActions: number;
}

export interface JesterScanResult {
  candidates: JesterInsightCandidate[];
  metrics: JesterScanMetrics;
}

export function toMillis(value: any): number | null {
  if (!value) return null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isNaN(t) ? null : t;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const t = new Date(value).getTime();
    return Number.isNaN(t) ? null : t;
  }
  if (typeof value.toDate === 'function') {
    const t = value.toDate().getTime();
    return Number.isNaN(t) ? null : t;
  }
  if (typeof value._seconds === 'number') {
    return value._seconds * 1000;
  }
  return null;
}

export function daysBetween(earlierMs: number | null, nowMs: number): number {
  if (earlierMs === null) return 0;
  const diff = nowMs - earlierMs;
  if (diff <= 0) return 0;
  return Math.floor(diff / (1000 * 60 * 60 * 24));
}

function isTaskBlocked(task: Task): boolean {
  const text = `${task.title || ''} ${task.description || ''}`.toLowerCase();
  return /\bblocked\b/.test(text);
}

/**
 * Pure, deterministic, DB-only signal scanner for Jester.
 * Produces deduplicated insight candidates keyed by stable `fingerprint` strings.
 */
export function scanProjectSignals(
  input: JesterScanInput,
  now: Date = new Date()
): JesterScanResult {
  const nowMs = now.getTime();
  const candidates: JesterInsightCandidate[] = [];

  const openTasks = input.tasks.filter(
    t => t.status !== 'Done' && t.status !== 'Archived'
  );
  const completedTasks = input.tasks.filter(t => t.status === 'Done');

  // 1. Blocked tasks
  const blockedTasks = openTasks.filter(isTaskBlocked);
  const blockedIds = new Set(blockedTasks.map(t => t.id));

  for (const task of blockedTasks) {
    const lastUpdated = toMillis(task.updatedAt) ?? toMillis(task.createdAt);
    const daysStale = daysBetween(lastUpdated, nowMs);
    candidates.push({
      kind: 'blocked_task',
      title: `Blocked task: ${task.title}`,
      summary: `"${task.title}" (${task.status}) is marked or described as blocked${daysStale > 0 ? ` (last updated ${daysStale}d ago)` : ''}.`,
      evidence: { taskId: task.id, status: task.status, daysStale },
      severity: 'warning',
      fingerprint: `blocked_task:${task.id}`,
    });
  }

  // 2. Stalled tasks (skip tasks already flagged as blocked)
  let stalledCount = 0;
  for (const task of openTasks) {
    if (blockedIds.has(task.id)) continue;
    const lastUpdated = toMillis(task.updatedAt) ?? toMillis(task.createdAt);
    const daysStale = daysBetween(lastUpdated, nowMs);

    if (task.status === 'In Progress' && daysStale >= STALLED_IN_PROGRESS_DAYS) {
      stalledCount++;
      candidates.push({
        kind: 'stalled_task',
        title: `Stalled in progress: ${task.title}`,
        summary: `"${task.title}" has been In Progress with no updates for ${daysStale} days.`,
        evidence: { taskId: task.id, status: task.status, daysStale, assigned: !!task.assignedToId },
        severity: 'warning',
        fingerprint: `stalled_task:${task.id}`,
      });
    } else if (task.status === 'To Do' && daysStale >= STALLED_TODO_DAYS) {
      stalledCount++;
      candidates.push({
        kind: 'stalled_task',
        title: `Aging To Do: ${task.title}`,
        summary: `"${task.title}" has sat in To Do for ${daysStale} days without movement.`,
        evidence: { taskId: task.id, status: task.status, daysStale, assigned: !!task.assignedToId },
        severity: 'nudge',
        fingerprint: `stalled_task:${task.id}`,
      });
    }
  }

  // 3. Funded goals ready to start
  const idleFundedGoals = input.fundingGoals.filter(
    g =>
      (g.fundingStatus === 'funded' || g.fundingStatus === 'overfunded') &&
      g.workStatus === 'not_started'
  );
  for (const goal of idleFundedGoals) {
    candidates.push({
      kind: 'funded_goal_idle',
      title: `Funded goal ready to start: ${goal.title}`,
      summary: `Funding goal "${goal.title}" is fully funded but work has not started yet.`,
      evidence: { goalId: goal.id, targetAmount: goal.targetAmount, fundingStatus: goal.fundingStatus },
      severity: 'nudge',
      fingerprint: `funded_goal_idle:${goal.id}`,
    });
  }

  // 4. Pending Queen actions
  if (input.pendingQueenActions.length > 0) {
    const count = input.pendingQueenActions.length;
    candidates.push({
      kind: 'pending_queen_action',
      title: `${count} Queen recommendation${count === 1 ? '' : 's'} awaiting sign-off`,
      summary: `Session Queen has ${count} pending action${count === 1 ? '' : 's'} waiting for lead review.`,
      evidence: { count, actionIds: input.pendingQueenActions.slice(0, 5).map(a => a.id) },
      severity: 'nudge',
      fingerprint: 'pending_queen_action:queue',
    });
  }

  // 5. Unassigned open tasks (consolidated summary)
  const unassignedTasks = openTasks.filter(t => !t.assignedToId);
  if (unassignedTasks.length > 0) {
    const count = unassignedTasks.length;
    candidates.push({
      kind: 'unassigned_task',
      title: `${count} unassigned open task${count === 1 ? '' : 's'}`,
      summary: `${count} open task${count === 1 ? '' : 's'} currently ${count === 1 ? 'has' : 'have'} no owner assigned.`,
      evidence: { count, sampleTitles: unassignedTasks.slice(0, 3).map(t => t.title) },
      severity: 'info',
      fingerprint: 'unassigned_task:summary',
    });
  }

  // 6. Momentum drop (published project older than 7d with no posts, discussions, or task updates in 14d)
  const projectAgeDays = daysBetween(toMillis(input.project.createdAt), nowMs);
  if (input.project.status === 'published' && projectAgeDays >= MIN_PROJECT_AGE_FOR_MOMENTUM_DAYS) {
    const publishedPosts = input.posts.filter(p => p.status !== 'draft' && !p.deletedAt);
    const activeDiscussions = input.discussions.filter(d => !d.deletedAt);

    const recentTimestamps: number[] = [];
    for (const p of publishedPosts) {
      const t = toMillis(p.createdAt);
      if (t !== null) recentTimestamps.push(t);
    }
    for (const d of activeDiscussions) {
      const t = toMillis(d.createdAt);
      if (t !== null) recentTimestamps.push(t);
    }
    for (const t of input.tasks) {
      const ts = toMillis(t.updatedAt) ?? toMillis(t.createdAt);
      if (ts !== null) recentTimestamps.push(ts);
    }
    for (const a of input.activities) {
      const ts = toMillis(a.timestamp);
      if (ts !== null) recentTimestamps.push(ts);
    }

    const latestActivityMs = recentTimestamps.length > 0 ? Math.max(...recentTimestamps) : null;
    const daysQuiet = latestActivityMs === null ? projectAgeDays : daysBetween(latestActivityMs, nowMs);

    if (daysQuiet >= MOMENTUM_QUIET_DAYS) {
      candidates.push({
        kind: 'momentum_drop',
        title: `Quiet project (${daysQuiet}d since last activity)`,
        summary: `No tasks updated, discussions posted, or updates published in the last ${daysQuiet} days.`,
        evidence: { daysQuiet },
        severity: 'nudge',
        fingerprint: 'momentum_drop:14d',
      });
    }
  }

  // 7. Missing context nudges (mission / currentFocus / active lead)
  const missingMission = !input.project.mission?.trim();
  const missingFocus = !input.project.currentFocus?.trim();
  if (missingMission || missingFocus) {
    const missingFields = [
      ...(missingMission ? ['Mission & Vision'] : []),
      ...(missingFocus ? ['Current Focus'] : []),
    ];
    candidates.push({
      kind: 'missing_context',
      title: `Missing ${missingFields.join(' & ')}`,
      summary: `Add ${missingFields.join(' and ')} in project settings so contributors and Jester have clearer context.`,
      evidence: { missingMission, missingFocus },
      severity: 'info',
      fingerprint: 'missing_context:mission_focus',
    });
  }

  const hasLead = Array.isArray(input.project.team) && input.project.team.some(m => m.role === 'lead');
  if (!hasLead) {
    candidates.push({
      kind: 'missing_context',
      title: 'No active project lead assigned',
      summary: 'Assign at least one team member with the Lead role so decisions and approvals have a clear owner.',
      evidence: { leadCount: 0 },
      severity: 'warning',
      fingerprint: 'missing_context:no_lead',
    });
  }

  // Sort by severity: warning -> nudge -> info
  const severityRank: Record<JesterInsight['severity'], number> = {
    warning: 0,
    nudge: 1,
    info: 2,
  };
  candidates.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);

  return {
    candidates,
    metrics: {
      openTasks: openTasks.length,
      completedTasks: completedTasks.length,
      stalledTasks: stalledCount,
      blockedTasks: blockedTasks.length,
      unassignedTasks: unassignedTasks.length,
      idleFundedGoals: idleFundedGoals.length,
      pendingQueenActions: input.pendingQueenActions.length,
    },
  };
}
