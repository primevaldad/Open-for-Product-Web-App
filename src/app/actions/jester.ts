'use server';

import { revalidatePath } from 'next/cache';
import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase.server';
import { getAuthenticatedUser } from '@/lib/session.server';
import {
  findProjectById,
  findTasksByProjectId,
  getDiscussionsForProject,
  getFundingGoalsForProject,
  getPostsByProject,
  getProjectActivityFeed,
} from '@/lib/data.server';
import { getPlatformConfigAction } from '@/app/actions/admin';
import { generateStructuredAi } from '@/lib/ai.server';
import {
  buildJesterProjectBriefPrompt,
  isFeatureEnabledForProject,
  JesterBriefResponseSchema,
  PROMPT_TEMPLATES,
  resolveGeminiModel,
  type JesterBriefContextInput,
} from '@/lib/ai/prompt-templates';
import { daysBetween, scanProjectSignals, toMillis } from '@/lib/jester/scanner';
import {
  ActivityType,
  type HydratedProject,
  type JesterBrief,
  type JesterInsight,
  type PlatformConfig,
  type QueenAction,
  type User,
} from '@/lib/types';

const BRIEF_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

function isLeadOwnerOrAdmin(project: HydratedProject, user: User): boolean {
  if (user.role === 'admin') return true;
  if (project.owner?.id === user.id) return true;
  return project.team.some(m => m.userId === user.id && m.role === 'lead');
}

async function authorizeJesterAccess(projectId: string): Promise<{
  ok: boolean;
  user?: User;
  project?: HydratedProject;
  config?: PlatformConfig;
  enabled?: boolean;
  error?: string;
}> {
  const user = await getAuthenticatedUser();
  if (!user) return { ok: false, error: 'Not authenticated' };

  const [project, configRes] = await Promise.all([
    findProjectById(projectId, user),
    getPlatformConfigAction(),
  ]);

  if (!project) return { ok: false, error: 'Project not found' };
  if (!isLeadOwnerOrAdmin(project, user)) {
    return { ok: false, error: 'Jester is only available to project leads, owners, and platform admins.' };
  }

  const config = configRes.success ? configRes.data : undefined;
  const enabled = isFeatureEnabledForProject(config, projectId, 'jester');

  return { ok: true, user, project, config, enabled };
}

async function fetchPendingQueenActions(projectId: string): Promise<QueenAction[]> {
  const snap = await adminDb
    .collection('projects')
    .doc(projectId)
    .collection('queen_actions')
    .where('status', '==', 'pending_approval')
    .get();

  return snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as QueenAction));
}

async function fetchStoredInsights(projectId: string): Promise<JesterInsight[]> {
  const snap = await adminDb
    .collection('projects')
    .doc(projectId)
    .collection('jester_insights')
    .get();

  const insights = snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as JesterInsight));

  const severityRank: Record<string, number> = { warning: 0, nudge: 1, info: 2 };
  return insights
    .filter(i => !i.dismissedAt)
    .sort((a, b) => (severityRank[a.severity] ?? 3) - (severityRank[b.severity] ?? 3));
}

async function fetchStoredBriefs(projectId: string, limitCount = 5): Promise<JesterBrief[]> {
  const snap = await adminDb
    .collection('projects')
    .doc(projectId)
    .collection('jester_briefs')
    .orderBy('generatedAt', 'desc')
    .limit(limitCount)
    .get();

  return snap.docs.map(doc => ({ id: doc.id, ...doc.data() } as JesterBrief));
}

/**
 * Fetches current Jester state for a project (latest brief, history, active insights, feature status).
 */
export async function getJesterStateAction(projectId: string): Promise<{
  success: boolean;
  enabled?: boolean;
  activeModel?: string;
  latestBrief?: JesterBrief | null;
  briefHistory?: JesterBrief[];
  insights?: JesterInsight[];
  error?: string;
}> {
  try {
    const auth = await authorizeJesterAccess(projectId);
    if (!auth.ok) return { success: false, error: auth.error };

    const { model } = resolveGeminiModel(auth.config?.activeAiModel);

    if (!auth.enabled) {
      return {
        success: true,
        enabled: false,
        activeModel: model,
        latestBrief: null,
        briefHistory: [],
        insights: [],
      };
    }

    const [briefHistory, insights] = await Promise.all([
      fetchStoredBriefs(projectId, 5),
      fetchStoredInsights(projectId),
    ]);

    return {
      success: true,
      enabled: true,
      activeModel: model,
      latestBrief: briefHistory[0] ?? null,
      briefHistory: JSON.parse(JSON.stringify(briefHistory)),
      insights: JSON.parse(JSON.stringify(insights)),
    };
  } catch (error: any) {
    console.error('getJesterStateAction failed:', error);
    return { success: false, error: error.message || 'Failed to load Jester state.' };
  }
}

/**
 * Runs the deterministic, DB-only Jester signal scan and synchronizes `jester_insights`
 * (deduplicating by fingerprint, preserving dismissed state, and removing resolved signals).
 */
async function executeDeterministicScan(projectId: string, project: HydratedProject) {
  const [tasks, posts, discussions, fundingGoals, pendingQueenActions, activities, existingSnap] =
    await Promise.all([
      findTasksByProjectId(projectId),
      getPostsByProject(projectId),
      getDiscussionsForProject(projectId),
      getFundingGoalsForProject(projectId),
      fetchPendingQueenActions(projectId),
      getProjectActivityFeed(projectId),
      adminDb.collection('projects').doc(projectId).collection('jester_insights').get(),
    ]);

  const now = new Date();
  const scanResult = scanProjectSignals(
    {
      project,
      tasks,
      posts,
      discussions,
      fundingGoals,
      pendingQueenActions,
      activities,
    },
    now
  );

  const insightsCol = adminDb.collection('projects').doc(projectId).collection('jester_insights');
  const existingByFingerprint = new Map<string, { id: string; data: JesterInsight }>();
  const batch = adminDb.batch();

  for (const doc of existingSnap.docs) {
    const data = { id: doc.id, ...doc.data() } as JesterInsight;
    if (data.fingerprint) {
      existingByFingerprint.set(data.fingerprint, { id: doc.id, data });
    }
  }

  const activeFingerprints = new Set<string>();
  const nowIso = now.toISOString();

  for (const candidate of scanResult.candidates) {
    activeFingerprints.add(candidate.fingerprint);
    const existing = existingByFingerprint.get(candidate.fingerprint);

    if (existing) {
      // Update summary/evidence while preserving dismissedAt/dismissedBy if user dismissed it
      batch.update(insightsCol.doc(existing.id), {
        title: candidate.title,
        summary: candidate.summary,
        evidence: candidate.evidence,
        severity: candidate.severity,
        updatedAt: nowIso,
      });
    } else {
      const ref = insightsCol.doc();
      const newInsight: JesterInsight = {
        id: ref.id,
        projectId,
        kind: candidate.kind,
        title: candidate.title,
        summary: candidate.summary,
        evidence: candidate.evidence,
        severity: candidate.severity,
        fingerprint: candidate.fingerprint,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      batch.set(ref, newInsight);
    }
  }

  // Auto-resolve insights whose condition is no longer present
  for (const [fingerprint, existing] of existingByFingerprint.entries()) {
    if (!activeFingerprints.has(fingerprint)) {
      batch.delete(insightsCol.doc(existing.id));
    }
  }

  await batch.commit();
  const activeInsights = await fetchStoredInsights(projectId);

  return {
    insights: activeInsights,
    metrics: scanResult.metrics,
    rawData: { tasks, posts, discussions, fundingGoals, pendingQueenActions, activities },
  };
}

export async function runJesterScanAction(projectId: string): Promise<{
  success: boolean;
  insights?: JesterInsight[];
  error?: string;
}> {
  try {
    const auth = await authorizeJesterAccess(projectId);
    if (!auth.ok || !auth.project) return { success: false, error: auth.error };
    if (!auth.enabled) {
      return { success: false, error: 'Jester is disabled for this project.' };
    }

    const { insights } = await executeDeterministicScan(projectId, auth.project);
    return { success: true, insights: JSON.parse(JSON.stringify(insights)) };
  } catch (error: any) {
    console.error('runJesterScanAction failed:', error);
    return { success: false, error: error.message || 'Failed to run Jester scan.' };
  }
}

export async function dismissJesterInsightAction(
  projectId: string,
  insightId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const auth = await authorizeJesterAccess(projectId);
    if (!auth.ok || !auth.user) return { success: false, error: auth.error };
    if (!auth.enabled) {
      return { success: false, error: 'Jester is disabled for this project.' };
    }

    await adminDb
      .collection('projects')
      .doc(projectId)
      .collection('jester_insights')
      .doc(insightId)
      .update({
        dismissedAt: new Date().toISOString(),
        dismissedBy: auth.user.id,
      });

    return { success: true };
  } catch (error: any) {
    console.error('dismissJesterInsightAction failed:', error);
    return { success: false, error: error.message || 'Failed to dismiss insight.' };
  }
}

export async function generateJesterBriefAction(
  projectId: string,
  options?: { force?: boolean }
): Promise<{
  success: boolean;
  brief?: JesterBrief;
  briefHistory?: JesterBrief[];
  insights?: JesterInsight[];
  cached?: boolean;
  error?: string;
}> {
  try {
    const auth = await authorizeJesterAccess(projectId);
    if (!auth.ok || !auth.project || !auth.user) {
      return { success: false, error: auth.error };
    }
    if (!auth.enabled) {
      return {
        success: false,
        error: 'Jester is currently disabled. Enable Jester Insights in Platform Admin to generate briefs.',
      };
    }

    const existingBriefs = await fetchStoredBriefs(projectId, 5);
    const latestBrief = existingBriefs[0];
    const now = new Date();
    const nowMs = now.getTime();

    // Respect 1-hour cache unless force refresh is requested
    if (!options?.force && latestBrief) {
      const lastGenMs = toMillis(latestBrief.generatedAt);
      if (lastGenMs !== null && nowMs - lastGenMs < BRIEF_CACHE_TTL_MS) {
        const insights = await fetchStoredInsights(projectId);
        return {
          success: true,
          brief: JSON.parse(JSON.stringify(latestBrief)),
          briefHistory: JSON.parse(JSON.stringify(existingBriefs)),
          insights: JSON.parse(JSON.stringify(insights)),
          cached: true,
        };
      }
    }

    // Run deterministic scan first so brief is grounded in fresh signals
    const { insights, metrics, rawData } = await executeDeterministicScan(projectId, auth.project);

    const openTasks = rawData.tasks.filter(t => t.status !== 'Done' && t.status !== 'Archived');
    const publishedPosts = rawData.posts
      .filter(p => p.status !== 'draft' && !p.deletedAt)
      .slice(0, 5);
    const activeDiscussions = rawData.discussions.filter(d => !d.deletedAt);

    const briefContext: JesterBriefContextInput = {
      project: {
        name: auth.project.name,
        tagline: auth.project.tagline || '',
        status: auth.project.status,
        progress: auth.project.progress ?? 0,
        mission: auth.project.mission?.slice(0, 600),
        currentFocus: auth.project.currentFocus?.slice(0, 600),
        teamCount: auth.project.team.length,
        leadCount: auth.project.team.filter(m => m.role === 'lead').length,
      },
      date: now.toISOString().slice(0, 10),
      taskSummary: {
        total: rawData.tasks.length,
        todo: rawData.tasks.filter(t => t.status === 'To Do').length,
        inProgress: rawData.tasks.filter(t => t.status === 'In Progress').length,
        done: metrics.completedTasks,
        unassigned: metrics.unassignedTasks,
      },
      openTasksSample: openTasks.slice(0, 15).map(t => ({
        title: t.title,
        status: t.status,
        assigned: !!t.assignedToId,
        daysSinceUpdate: daysBetween(toMillis(t.updatedAt) ?? toMillis(t.createdAt), nowMs),
      })),
      recentPosts: publishedPosts.map(p => ({
        title: p.title,
        date: (toMillis(p.createdAt) ? new Date(toMillis(p.createdAt)!).toISOString().slice(0, 10) : ''),
        excerpt: (p.content || '').replace(/\s+/g, ' ').slice(0, 220),
      })),
      recentDiscussionsCount: activeDiscussions.length,
      recentDiscussionsSample: activeDiscussions.slice(0, 10).map(d => ({
        date: (toMillis(d.createdAt) ? new Date(toMillis(d.createdAt)!).toISOString().slice(0, 10) : ''),
        excerpt: (d.content || '').replace(/\s+/g, ' ').slice(0, 180),
      })),
      recentActivities: rawData.activities.slice(0, 20).map(a => ({
        type: a.type,
        date: (toMillis(a.timestamp) ? new Date(toMillis(a.timestamp)!).toISOString().slice(0, 10) : ''),
        summary: a.context?.taskTitle || a.context?.projectStatus || undefined,
      })),
      activeInsights: insights.map(i => ({
        kind: i.kind,
        severity: i.severity,
        title: i.title,
        summary: i.summary,
      })),
      pendingQueenActions: rawData.pendingQueenActions.slice(0, 10).map(a => ({
        type: a.type,
        title: a.payload?.title || a.type,
        proposedAt: typeof a.proposedAt === 'string' ? a.proposedAt.slice(0, 10) : '',
      })),
    };

    const { systemInstruction, userPrompt } = buildJesterProjectBriefPrompt(briefContext);

    const aiRes = await generateStructuredAi({
      configuredModel: auth.config?.activeAiModel,
      promptTemplateId: PROMPT_TEMPLATES.JESTER_PROJECT_BRIEF_V1,
      systemInstruction,
      userPrompt,
      schema: JesterBriefResponseSchema,
      projectId,
      triggeredBy: 'jester',
    });

    if (!aiRes.success || !aiRes.data) {
      return {
        success: false,
        insights: JSON.parse(JSON.stringify(insights)),
        error: aiRes.error || 'Jester could not generate a brief right now.',
      };
    }

    const generatedAt = new Date().toISOString();
    const briefRef = adminDb
      .collection('projects')
      .doc(projectId)
      .collection('jester_briefs')
      .doc();

    const newBrief: JesterBrief = {
      id: briefRef.id,
      projectId,
      generatedBy: auth.user.id,
      generatedAt,
      model: aiRes.model,
      promptTemplateId: PROMPT_TEMPLATES.JESTER_PROJECT_BRIEF_V1,
      markdown: aiRes.data.user_visible || '',
      momentum: aiRes.data.structured?.momentum || 'steady',
      oneLineForecast: aiRes.data.structured?.oneLineForecast || 'Project brief generated.',
      counts: {
        happenings: aiRes.data.structured?.counts?.happenings ?? 0,
        stalls: aiRes.data.structured?.counts?.stalls ?? 0,
        signOffs: aiRes.data.structured?.counts?.signOffs ?? 0,
      },
      signalSnapshot: {
        openTasks: metrics.openTasks,
        completedTasks: metrics.completedTasks,
        stalledTasks: metrics.stalledTasks,
        blockedTasks: metrics.blockedTasks,
        activeInsights: insights.length,
        pendingQueenActions: metrics.pendingQueenActions,
      },
      aiCallLogId: aiRes.aiCallLogId,
    };

    const batch = adminDb.batch();
    batch.set(briefRef, newBrief);

    // Update lightweight denormalized summary on the project doc for ProjectCard forecast
    batch.update(adminDb.collection('projects').doc(projectId), {
      jesterSummary: {
        forecast: newBrief.oneLineForecast,
        momentum: newBrief.momentum,
        updatedAt: generatedAt,
      },
    });

    // Record activity event
    const activityRef = adminDb.collection('activity').doc();
    batch.set(activityRef, {
      type: ActivityType.JesterBriefGenerated,
      actorId: auth.user.id,
      timestamp: FieldValue.serverTimestamp(),
      projectId,
      context: {
        projectName: auth.project.name,
        jesterInsightId: briefRef.id,
      },
    });

    await batch.commit();

    revalidatePath(`/projects/${projectId}`);
    revalidatePath('/projects');

    const updatedHistory = [newBrief, ...existingBriefs].slice(0, 5);

    return {
      success: true,
      brief: JSON.parse(JSON.stringify(newBrief)),
      briefHistory: JSON.parse(JSON.stringify(updatedHistory)),
      insights: JSON.parse(JSON.stringify(insights)),
      cached: false,
    };
  } catch (error: any) {
    console.error('generateJesterBriefAction failed:', error);
    return { success: false, error: error.message || 'Failed to generate Jester brief.' };
  }
}
