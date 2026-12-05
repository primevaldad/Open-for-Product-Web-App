import { scanProjectSignals, type JesterScanInput } from '@/lib/jester/scanner';
import {
  isFeatureEnabledForProject,
  JesterBriefResponseSchema,
  resolveGeminiModel,
} from '@/lib/ai/prompt-templates';
import type { PlatformConfig, Task } from '@/lib/types';

const NOW = new Date('2026-12-04T12:00:00.000Z');
const daysAgo = (days: number) =>
  new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

function makeBaseInput(overrides: Partial<JesterScanInput> = {}): JesterScanInput {
  return {
    project: {
      id: 'proj-1',
      name: 'Open for Product',
      status: 'published',
      mission: 'Build cooperative product tooling.',
      currentFocus: 'Ship Jester Pass 1.',
      createdAt: daysAgo(30),
      team: [{ userId: 'u1', role: 'lead' }],
    },
    tasks: [],
    posts: [
      {
        id: 'post-1',
        projectId: 'proj-1',
        userId: 'u1',
        title: 'Weekly update',
        content: 'Shipping things.',
        tags: [],
        steemStatus: 'none',
        status: 'published',
        createdAt: daysAgo(2),
        updatedAt: daysAgo(2),
      },
    ],
    discussions: [],
    fundingGoals: [],
    pendingQueenActions: [],
    activities: [],
    ...overrides,
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    projectId: 'proj-1',
    title: 'Implement feature',
    description: 'Normal task description',
    status: 'In Progress',
    createdBy: 'u1',
    assignedToId: 'u1',
    createdAt: daysAgo(10),
    updatedAt: daysAgo(1),
    ...overrides,
  };
}

describe('Jester deterministic scanner', () => {
  it('returns zero friction signals for a healthy, active project', () => {
    const input = makeBaseInput({
      tasks: [makeTask({ id: 't1', status: 'In Progress', updatedAt: daysAgo(1) })],
    });
    const result = scanProjectSignals(input, NOW);
    expect(result.candidates).toHaveLength(0);
    expect(result.metrics.openTasks).toBe(1);
    expect(result.metrics.stalledTasks).toBe(0);
    expect(result.metrics.blockedTasks).toBe(0);
  });

  it('flags blocked tasks as warning and does not double-count them as stalled', () => {
    const input = makeBaseInput({
      tasks: [
        makeTask({
          id: 't-blocked',
          title: 'Deploy API (blocked on credentials)',
          status: 'In Progress',
          updatedAt: daysAgo(12),
        }),
      ],
    });
    const result = scanProjectSignals(input, NOW);
    expect(result.metrics.blockedTasks).toBe(1);
    expect(result.metrics.stalledTasks).toBe(0);
    expect(result.candidates.map(c => c.fingerprint)).toEqual(['blocked_task:t-blocked']);
    expect(result.candidates[0].severity).toBe('warning');
  });

  it('detects stalled In Progress (>=7d) as warning and aging To Do (>=14d) as nudge', () => {
    const input = makeBaseInput({
      tasks: [
        makeTask({ id: 't-ip-stale', status: 'In Progress', updatedAt: daysAgo(8) }),
        makeTask({ id: 't-todo-stale', status: 'To Do', updatedAt: daysAgo(15) }),
        makeTask({ id: 't-todo-fresh', status: 'To Do', updatedAt: daysAgo(5) }),
        makeTask({ id: 't-done-old', status: 'Done', updatedAt: daysAgo(30) }),
      ],
    });
    const result = scanProjectSignals(input, NOW);
    expect(result.metrics.stalledTasks).toBe(2);
    expect(result.metrics.completedTasks).toBe(1);

    const ipSignal = result.candidates.find(c => c.fingerprint === 'stalled_task:t-ip-stale');
    const todoSignal = result.candidates.find(c => c.fingerprint === 'stalled_task:t-todo-stale');
    expect(ipSignal?.severity).toBe('warning');
    expect(todoSignal?.severity).toBe('nudge');
    expect(result.candidates.find(c => c.fingerprint === 'stalled_task:t-todo-fresh')).toBeUndefined();
    expect(result.candidates.find(c => c.fingerprint === 'stalled_task:t-done-old')).toBeUndefined();
  });

  it('detects funded idle goals, pending Queen actions, unassigned tasks, momentum drop, and missing context', () => {
    const input = makeBaseInput({
      project: {
        id: 'proj-1',
        name: 'Quiet Project',
        status: 'published',
        mission: '',
        currentFocus: '   ',
        createdAt: daysAgo(40),
        team: [{ userId: 'u2', role: 'participant' }],
      },
      posts: [],
      tasks: [
        makeTask({
          id: 't-unassigned',
          status: 'To Do',
          assignedToId: undefined,
          createdAt: daysAgo(20),
          updatedAt: daysAgo(20),
        }),
      ],
      fundingGoals: [
        {
          id: 'goal-1',
          projectId: 'proj-1',
          title: 'Design Sprint',
          description: '',
          category: 'labor',
          minimumStartAmount: 100,
          targetAmount: 500,
          directedValue: 500,
          lockedValue: 500,
          confirmedValue: 500,
          pendingValue: 0,
          pledgedValue: 0,
          placeholderValue: 0,
          spentAmount: 0,
          fundingStatus: 'funded',
          priority: 'high',
          workStatus: 'not_started',
          visibility: 'public',
          createdBy: 'u1',
          assignedOwnerId: null,
          dueDate: null,
          notes: '',
          createdAt: daysAgo(20),
          updatedAt: daysAgo(20),
        },
      ],
      pendingQueenActions: [
        {
          id: 'qa-1',
          projectId: 'proj-1',
          type: 'task_recommendation',
          status: 'pending_approval',
          payload: { title: 'Add tests' },
          proposedAt: daysAgo(1),
        },
      ],
    });

    const result = scanProjectSignals(input, NOW);
    const fingerprints = result.candidates.map(c => c.fingerprint);
    expect(fingerprints).toContain('missing_context:no_lead');
    expect(fingerprints).toContain('missing_context:mission_focus');
    expect(fingerprints).toContain('funded_goal_idle:goal-1');
    expect(fingerprints).toContain('pending_queen_action:queue');
    expect(fingerprints).toContain('unassigned_task:summary');
    expect(fingerprints).toContain('momentum_drop:14d');

    // Verify warnings are sorted before nudges and infos
    const ranks = result.candidates.map(c =>
      c.severity === 'warning' ? 0 : c.severity === 'nudge' ? 1 : 2
    );
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });
});

describe('AI foundation helpers', () => {
  it('resolves per-project overrides before global feature flags', () => {
    const config: PlatformConfig = {
      id: 'global_settings',
      activeAiModel: 'gemini-2.5-flash',
      defaultFeaturesEnabled: { jester: false, queen: true },
      projectOverrides: {
        'pilot-proj': { jester: true, queen: false },
      },
      adminUserIds: [],
    };

    expect(isFeatureEnabledForProject(config, 'pilot-proj', 'jester')).toBe(true);
    expect(isFeatureEnabledForProject(config, 'pilot-proj', 'queen')).toBe(false);
    expect(isFeatureEnabledForProject(config, 'other-proj', 'jester')).toBe(false);
    expect(isFeatureEnabledForProject(config, 'other-proj', 'queen')).toBe(true);
  });

  it('normalizes retired Gemini 1.5 and 2.5 model IDs to current Gemini models', () => {
    expect(resolveGeminiModel('gemini-1.5-pro')).toEqual({
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
    });
    expect(resolveGeminiModel('gemini-2.5-pro')).toEqual({
      provider: 'gemini',
      model: 'gemini-4-hydrogen',
    });
    expect(resolveGeminiModel('gemini-1.5-flash')).toEqual({
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
    });
    expect(resolveGeminiModel('gemini-2.5-flash')).toEqual({
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
    });
    expect(resolveGeminiModel(undefined)).toEqual({
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
    });
    expect(resolveGeminiModel('gemini-4-neon')).toEqual({
      provider: 'gemini',
      model: 'gemini-4-neon',
    });
    expect(resolveGeminiModel('perplexity-computer')).toEqual({
      provider: 'perplexity-computer',
      model: 'perplexity-computer',
    });
  });

  it('validates structured Jester brief payloads', () => {
    const valid = JesterBriefResponseSchema.safeParse({
      user_visible: '# Project Brief — Demo — 2026-12-04\n## What happened\n- Shipped v1.',
      structured: {
        momentum: 'steady',
        oneLineForecast: 'Steady progress with 1 task waiting for review.',
        counts: { happenings: 1, stalls: 0, signOffs: 1 },
      },
    });
    expect(valid.success).toBe(true);
  });
});
