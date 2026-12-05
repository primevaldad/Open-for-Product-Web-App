import { z } from 'zod';
import type { JesterInsight, JesterMomentum, PlatformConfig } from '@/lib/types';

export const PROMPT_TEMPLATES = {
  JESTER_PROJECT_BRIEF_V1: 'jester_project_brief_v1',
} as const;

export type PromptTemplateId = (typeof PROMPT_TEMPLATES)[keyof typeof PROMPT_TEMPLATES];

export const DEFAULT_AI_MODEL = 'gemini-3.5-flash-lite';

export const SUPPORTED_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-4-hydrogen',
  'gemini-4-neon',
] as const;

/**
 * Normalizes stored model IDs from PlatformConfig (including retired gemini-1.5-* / gemini-2.5-* values)
 * to currently supported Gemini model identifiers.
 */
export function resolveGeminiModel(configuredModel?: string): {
  provider: 'gemini' | 'perplexity-computer';
  model: string;
} {
  if (!configuredModel) {
    return { provider: 'gemini', model: DEFAULT_AI_MODEL };
  }
  if (configuredModel === 'perplexity-computer') {
    return { provider: 'perplexity-computer', model: 'perplexity-computer' };
  }
  if (configuredModel === 'gemini-1.5-flash' || configuredModel === 'gemini-2.5-flash') {
    return { provider: 'gemini', model: 'gemini-3.5-flash-lite' };
  }
  if (configuredModel === 'gemini-1.5-pro' || configuredModel === 'gemini-2.5-pro') {
    return { provider: 'gemini', model: 'gemini-4-hydrogen' };
  }
  return { provider: 'gemini', model: configuredModel };
}

/**
 * Resolves a feature flag for a specific project, honoring per-project overrides
 * before falling back to global defaults.
 */
export function isFeatureEnabledForProject(
  config: PlatformConfig | null | undefined,
  projectId: string,
  feature: 'jester' | 'queen'
): boolean {
  if (!config) return false;
  const projectOverride = config.projectOverrides?.[projectId]?.[feature];
  if (typeof projectOverride === 'boolean') {
    return projectOverride;
  }
  return !!config.defaultFeaturesEnabled?.[feature];
}

export const JesterBriefResponseSchema = z.object({
  user_visible: z.string().min(1),
  structured: z.object({
    momentum: z.enum(['strong', 'steady', 'stalling', 'quiet']),
    oneLineForecast: z.string().min(1).max(160),
    counts: z.object({
      happenings: z.number().int().min(0),
      stalls: z.number().int().min(0),
      signOffs: z.number().int().min(0),
    }),
  }),
});

export type JesterBriefModelOutput = z.infer<typeof JesterBriefResponseSchema>;

export interface JesterBriefContextInput {
  project: {
    name: string;
    tagline: string;
    status: string;
    progress: number;
    mission?: string;
    currentFocus?: string;
    teamCount: number;
    leadCount: number;
  };
  date: string;
  taskSummary: {
    total: number;
    todo: number;
    inProgress: number;
    done: number;
    unassigned: number;
  };
  openTasksSample: Array<{
    title: string;
    status: string;
    assigned: boolean;
    daysSinceUpdate: number;
  }>;
  recentPosts: Array<{
    title: string;
    date: string;
    excerpt: string;
  }>;
  recentDiscussionsCount: number;
  recentDiscussionsSample: Array<{
    date: string;
    excerpt: string;
  }>;
  recentActivities: Array<{
    type: string;
    date: string;
    summary?: string;
  }>;
  activeInsights: Array<Pick<JesterInsight, 'kind' | 'severity' | 'title' | 'summary'>>;
  pendingQueenActions: Array<{
    type: string;
    title: string;
    proposedAt: string;
  }>;
}

export function buildJesterProjectBriefPrompt(ctx: JesterBriefContextInput): {
  systemInstruction: string;
  userPrompt: string;
} {
  const systemInstruction = [
    'You are Jester, the sensemaker for an Open for Product project.',
    'Your job is to observe project telemetry, tasks, updates, and deterministic signals, then write a concise, grounded, slightly dry project brief for the project lead.',
    'Rules:',
    '- Be brief, specific, and grounded strictly in the provided JSON context. Never invent tasks, names, metrics, or events that are not in the input.',
    '- No hype, no filler adjectives, no corporate buzzwords.',
    '- If there is little or no recent activity, say so plainly and suggest 1-2 small concrete next steps.',
    '- Always respond with valid JSON matching the exact requested schema.',
  ].join('\n');

  const userPrompt = `Produce a project brief for the project lead using the structured project context below.

PROJECT CONTEXT (JSON):
${JSON.stringify(ctx, null, 2)}

Compose the "user_visible" field in this exact Markdown structure (omit empty filler bullets; keep each section to 1-4 concise bullets):

# Project Brief — ${ctx.project.name} — ${ctx.date}

## What happened
- ...

## What matters now
- ...

## Where momentum is stalling
- ...

## What should happen next
- ...

## What needs your sign-off
- ...

Return ONLY valid JSON matching this exact shape:
{
  "user_visible": "<markdown string following the template above>",
  "structured": {
    "momentum": "strong" | "steady" | "stalling" | "quiet",
    "oneLineForecast": "<single crisp sentence <= 120 chars summarizing project momentum for the project card>",
    "counts": {
      "happenings": <integer count of notable recent events>,
      "stalls": <integer count of stalled/blocked items>,
      "signOffs": <integer count of items needing lead sign-off>
    }
  }
}`;

  return { systemInstruction, userPrompt };
}

export const MOMENTUM_LABELS: Record<JesterMomentum, string> = {
  strong: 'Strong Momentum',
  steady: 'Steady Progress',
  stalling: 'Stalling',
  quiet: 'Quiet',
};
