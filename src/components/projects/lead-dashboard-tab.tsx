'use client';

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { formatDistanceToNow } from 'date-fns';
import type { JesterBrief, JesterInsight, JesterMomentum, QueenAction } from '@/lib/types';
import { getPendingQueenActionsAction, approveQueenAction, rejectQueenAction } from '@/app/actions/queen';
import {
    getJesterStateAction,
    runJesterScanAction,
    generateJesterBriefAction,
    dismissJesterInsightAction,
} from '@/app/actions/jester';
import { MOMENTUM_LABELS } from '@/lib/ai/prompt-templates';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import Markdown from '@/components/ui/markdown';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import {
    CheckCircle2,
    XCircle,
    Loader2,
    Sparkles,
    AlertCircle,
    AlertTriangle,
    Info,
    RefreshCw,
    Radar,
    X,
    FileText,
    Settings,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

interface LeadDashboardTabProps {
    projectId: string;
    isJesterEnabled?: boolean;
    isAdmin?: boolean;
}

const MOMENTUM_STYLES: Record<JesterMomentum, string> = {
    strong: 'bg-emerald-500/15 text-emerald-700 border-emerald-300 dark:text-emerald-300 dark:border-emerald-800',
    steady: 'bg-blue-500/15 text-blue-700 border-blue-300 dark:text-blue-300 dark:border-blue-800',
    stalling: 'bg-amber-500/15 text-amber-800 border-amber-300 dark:text-amber-300 dark:border-amber-800',
    quiet: 'bg-slate-500/15 text-slate-700 border-slate-300 dark:text-slate-300 dark:border-slate-700',
};

const SEVERITY_STYLES: Record<JesterInsight['severity'], { border: string; icon: typeof AlertTriangle; iconColor: string; badge: string }> = {
    warning: {
        border: 'border-amber-300/80 bg-amber-50/40 dark:border-amber-800/80 dark:bg-amber-950/20',
        icon: AlertTriangle,
        iconColor: 'text-amber-600 dark:text-amber-400',
        badge: 'border-amber-300 text-amber-800 bg-amber-100/60 dark:border-amber-700 dark:text-amber-300 dark:bg-amber-950/40',
    },
    nudge: {
        border: 'border-indigo-200/80 bg-indigo-50/30 dark:border-indigo-900/70 dark:bg-indigo-950/15',
        icon: AlertCircle,
        iconColor: 'text-indigo-600 dark:text-indigo-400',
        badge: 'border-indigo-200 text-indigo-700 bg-indigo-50 dark:border-indigo-800 dark:text-indigo-300 dark:bg-indigo-950/40',
    },
    info: {
        border: 'border-border bg-muted/20',
        icon: Info,
        iconColor: 'text-muted-foreground',
        badge: 'border-border text-muted-foreground bg-muted/40',
    },
};

export function LeadDashboardTab({
    projectId,
    isJesterEnabled: initialJesterEnabled,
    isAdmin = false,
}: LeadDashboardTabProps) {
    const [actions, setActions] = useState<QueenAction[]>([]);
    const [isLoadingQueen, setIsLoadingQueen] = useState(true);
    const [processingId, setProcessingId] = useState<string | null>(null);

    // Jester state
    const [jesterEnabled, setJesterEnabled] = useState<boolean>(initialJesterEnabled ?? false);
    const [activeModel, setActiveModel] = useState<string>('gemini-3.5-flash-lite');
    const [insights, setInsights] = useState<JesterInsight[]>([]);
    const [briefHistory, setBriefHistory] = useState<JesterBrief[]>([]);
    const [selectedBriefId, setSelectedBriefId] = useState<string>('');
    const [isLoadingJester, setIsLoadingJester] = useState(true);
    const [isScanning, setIsScanning] = useState(false);
    const [isGeneratingBrief, setIsGeneratingBrief] = useState(false);
    const [dismissingId, setDismissingId] = useState<string | null>(null);

    const { toast } = useToast();

    const fetchDashboardData = useCallback(async () => {
        setIsLoadingQueen(true);
        setIsLoadingJester(true);

        const [queenRes, jesterRes] = await Promise.all([
            getPendingQueenActionsAction(projectId),
            getJesterStateAction(projectId),
        ]);

        if (queenRes.success && queenRes.data) {
            setActions(queenRes.data);
        } else {
            toast({ title: 'Error', description: 'Failed to load Queen recommendations.', variant: 'destructive' });
        }
        setIsLoadingQueen(false);

        if (jesterRes.success) {
            setJesterEnabled(!!jesterRes.enabled);
            if (jesterRes.activeModel) setActiveModel(jesterRes.activeModel);
            setInsights(jesterRes.insights || []);
            const history = jesterRes.briefHistory || [];
            setBriefHistory(history);
            setSelectedBriefId(history[0]?.id || '');
        } else if (jesterRes.error) {
            toast({ title: 'Jester Error', description: jesterRes.error, variant: 'destructive' });
        }
        setIsLoadingJester(false);
    }, [projectId, toast]);

    useEffect(() => {
        fetchDashboardData();
    }, [fetchDashboardData]);

    const handleApprove = async (actionId: string) => {
        setProcessingId(actionId);
        const res = await approveQueenAction(projectId, actionId);
        if (res.success) {
            toast({ title: 'Approved', description: 'Task has been created and added to the board.' });
            setActions(prev => prev.filter(a => a.id !== actionId));
        } else {
            toast({ title: 'Error', description: res.error || 'Failed to approve action.', variant: 'destructive' });
        }
        setProcessingId(null);
    };

    const handleReject = async (actionId: string) => {
        setProcessingId(actionId);
        const res = await rejectQueenAction(projectId, actionId);
        if (res.success) {
            toast({ title: 'Rejected', description: 'Recommendation dismissed.' });
            setActions(prev => prev.filter(a => a.id !== actionId));
        } else {
            toast({ title: 'Error', description: res.error || 'Failed to reject action.', variant: 'destructive' });
        }
        setProcessingId(null);
    };

    const handleRunScan = async () => {
        setIsScanning(true);
        const res = await runJesterScanAction(projectId);
        if (res.success && res.insights) {
            setInsights(res.insights);
            toast({
                title: 'Signal Scan Complete',
                description:
                    res.insights.length > 0
                        ? `Found ${res.insights.length} active signal${res.insights.length === 1 ? '' : 's'}.`
                        : 'No stalled tasks or friction signals found.',
            });
        } else {
            toast({
                title: 'Scan Failed',
                description: res.error || 'Could not run deterministic scan.',
                variant: 'destructive',
            });
        }
        setIsScanning(false);
    };

    const handleDismissInsight = async (insightId: string) => {
        setDismissingId(insightId);
        const res = await dismissJesterInsightAction(projectId, insightId);
        if (res.success) {
            setInsights(prev => prev.filter(i => i.id !== insightId));
            toast({ title: 'Signal dismissed' });
        } else {
            toast({
                title: 'Error',
                description: res.error || 'Could not dismiss signal.',
                variant: 'destructive',
            });
        }
        setDismissingId(null);
    };

    const handleGenerateBrief = async (force = false) => {
        setIsGeneratingBrief(true);
        const res = await generateJesterBriefAction(projectId, { force });
        if (res.success && res.brief) {
            if (res.insights) setInsights(res.insights);
            if (res.briefHistory) {
                setBriefHistory(res.briefHistory);
            } else {
                setBriefHistory(prev => [res.brief!, ...prev.filter(b => b.id !== res.brief!.id)].slice(0, 5));
            }
            setSelectedBriefId(res.brief.id);
            toast({
                title: res.cached ? 'Showing Cached Brief' : 'Jester Brief Ready',
                description: res.cached
                    ? 'A brief was generated within the last hour. Use Force Refresh to regenerate.'
                    : `Generated with ${res.brief.model}.`,
            });
        } else {
            if (res.insights) setInsights(res.insights);
            toast({
                title: 'Brief Generation Failed',
                description: res.error || 'Jester could not generate a brief right now.',
                variant: 'destructive',
            });
        }
        setIsGeneratingBrief(false);
    };

    const activeBrief =
        briefHistory.find(b => b.id === selectedBriefId) ?? briefHistory[0] ?? null;

    const isLatestBriefFresh =
        briefHistory[0] &&
        Date.now() - new Date(briefHistory[0].generatedAt).getTime() < 60 * 60 * 1000;

    return (
        <div className="p-2 sm:p-4 space-y-10 max-w-5xl mx-auto">
            <div>
                <h2 className="text-2xl font-bold flex items-center gap-2">
                    <Sparkles className="h-6 w-6 text-primary" />
                    Lead Dashboard
                </h2>
                <p className="text-muted-foreground mt-1 text-sm">
                    Jester sensemaking signals, project briefs, and Session Queen approvals.
                </p>
            </div>

            {/* ================================================================
                JESTER WORKSPACE (Deterministic Scan + Project Brief)
                ================================================================ */}
            <div className="space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b pb-3">
                    <div>
                        <h3 className="text-xl font-semibold flex items-center gap-2">
                            <Radar className="h-5 w-5 text-indigo-500" />
                            Jester Sensemaker
                        </h3>
                        <p className="text-xs text-muted-foreground mt-0.5">
                            Deterministic momentum scan (instant, free) and on-demand project briefs ({activeModel}).
                        </p>
                    </div>
                    {jesterEnabled && (
                        <div className="flex items-center gap-2 flex-wrap">
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={handleRunScan}
                                disabled={isScanning || isGeneratingBrief}
                                className="gap-1.5"
                            >
                                {isScanning ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                    <Radar className="h-3.5 w-3.5" />
                                )}
                                Refresh Scan
                            </Button>
                            <Button
                                size="sm"
                                onClick={() => handleGenerateBrief(false)}
                                disabled={isGeneratingBrief}
                                className="gap-1.5"
                            >
                                {isGeneratingBrief ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                    <Sparkles className="h-3.5 w-3.5" />
                                )}
                                {briefHistory.length > 0 ? 'Refresh Brief' : 'Generate Brief'}
                            </Button>
                            {isLatestBriefFresh && (
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => handleGenerateBrief(true)}
                                    disabled={isGeneratingBrief}
                                    className="gap-1.5 text-xs text-muted-foreground"
                                    title="Bypass the 1-hour cache and generate a fresh brief now"
                                >
                                    <RefreshCw className="h-3.5 w-3.5" />
                                    Force Refresh
                                </Button>
                            )}
                        </div>
                    )}
                </div>

                {isLoadingJester ? (
                    <div className="flex justify-center p-8">
                        <Loader2 className="h-7 w-7 animate-spin text-muted-foreground" />
                    </div>
                ) : !jesterEnabled ? (
                    <Card className="border-dashed bg-muted/20">
                        <CardContent className="p-6 text-center space-y-3">
                            <p className="text-sm font-medium">Jester Insights is currently disabled for this project.</p>
                            <p className="text-xs text-muted-foreground max-w-md mx-auto">
                                Ask a platform admin to enable Jester globally or for this project in Platform Admin settings.
                            </p>
                            {isAdmin && (
                                <Button asChild variant="outline" size="sm" className="gap-1.5 mt-2">
                                    <Link href="/admin">
                                        <Settings className="h-3.5 w-3.5" />
                                        Open Platform Admin
                                    </Link>
                                </Button>
                            )}
                        </CardContent>
                    </Card>
                ) : (
                    <div className="space-y-6">
                        {/* 1. Deterministic Signals Strip */}
                        <div className="space-y-3">
                            <div className="flex items-center justify-between">
                                <h4 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-2">
                                    Active Signals
                                    <Badge variant="secondary" className="text-[10px]">
                                        {insights.length}
                                    </Badge>
                                </h4>
                            </div>

                            {insights.length === 0 ? (
                                <div className="p-5 border border-dashed rounded-xl bg-card/50 text-center space-y-1">
                                    <p className="text-sm text-muted-foreground">
                                        No active friction signals right now.
                                    </p>
                                    <p className="text-xs text-muted-foreground">
                                        Click <strong>Refresh Scan</strong> to check tasks, funding goals, and project momentum.
                                    </p>
                                </div>
                            ) : (
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                    {insights.map(insight => {
                                        const style = SEVERITY_STYLES[insight.severity] ?? SEVERITY_STYLES.info;
                                        const Icon = style.icon;
                                        return (
                                            <div
                                                key={insight.id}
                                                className={cn(
                                                    'rounded-lg border p-3.5 flex items-start justify-between gap-3 transition-colors',
                                                    style.border
                                                )}
                                            >
                                                <div className="flex items-start gap-2.5 min-w-0">
                                                    <Icon className={cn('h-4 w-4 mt-0.5 shrink-0', style.iconColor)} />
                                                    <div className="space-y-1 min-w-0">
                                                        <div className="flex items-center gap-2 flex-wrap">
                                                            <p className="text-sm font-semibold leading-snug break-words">
                                                                {insight.title || insight.kind.replace(/_/g, ' ')}
                                                            </p>
                                                            <Badge
                                                                variant="outline"
                                                                className={cn('text-[9px] uppercase tracking-wider py-0 px-1.5', style.badge)}
                                                            >
                                                                {insight.severity}
                                                            </Badge>
                                                        </div>
                                                        <p className="text-xs text-muted-foreground leading-relaxed">
                                                            {insight.summary}
                                                        </p>
                                                    </div>
                                                </div>
                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    className="h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground"
                                                    onClick={() => handleDismissInsight(insight.id)}
                                                    disabled={dismissingId === insight.id}
                                                    title="Dismiss signal"
                                                >
                                                    {dismissingId === insight.id ? (
                                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                                    ) : (
                                                        <X className="h-3.5 w-3.5" />
                                                    )}
                                                </Button>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        {/* 2. Project Brief Card */}
                        <div className="space-y-3">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                <h4 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-2">
                                    <FileText className="h-4 w-4" />
                                    Jester&apos;s Project Brief
                                </h4>
                                {briefHistory.length > 1 && (
                                    <Select value={selectedBriefId} onValueChange={setSelectedBriefId}>
                                        <SelectTrigger className="w-full sm:w-[240px] h-8 text-xs">
                                            <SelectValue placeholder="Select brief version" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {briefHistory.map((b, idx) => (
                                                <SelectItem key={b.id} value={b.id} className="text-xs">
                                                    {idx === 0 ? 'Latest — ' : ''}
                                                    {new Date(b.generatedAt).toLocaleString()}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                )}
                            </div>

                            {activeBrief ? (
                                <Card className="overflow-hidden shadow-sm">
                                    <CardHeader className="bg-muted/30 border-b py-3.5 px-5 space-y-2">
                                        <div className="flex items-center justify-between gap-2 flex-wrap">
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <Badge
                                                    variant="outline"
                                                    className={cn(
                                                        'text-[10px] font-semibold uppercase tracking-wider',
                                                        MOMENTUM_STYLES[activeBrief.momentum] ?? MOMENTUM_STYLES.steady
                                                    )}
                                                >
                                                    {MOMENTUM_LABELS[activeBrief.momentum] || activeBrief.momentum}
                                                </Badge>
                                                <span className="text-xs text-muted-foreground">
                                                    Generated {formatDistanceToNow(new Date(activeBrief.generatedAt), { addSuffix: true })}
                                                </span>
                                                <span className="text-[11px] font-mono text-muted-foreground/80">
                                                    · {activeBrief.model}
                                                </span>
                                            </div>
                                            {activeBrief.signalSnapshot && (
                                                <div className="flex items-center gap-2 text-[11px] text-muted-foreground flex-wrap">
                                                    <span>{activeBrief.signalSnapshot.openTasks} open</span>
                                                    <span>·</span>
                                                    <span>{activeBrief.signalSnapshot.completedTasks} done</span>
                                                    {activeBrief.signalSnapshot.stalledTasks > 0 && (
                                                        <>
                                                            <span>·</span>
                                                            <span className="text-amber-600 dark:text-amber-400 font-medium">
                                                                {activeBrief.signalSnapshot.stalledTasks} stalled
                                                            </span>
                                                        </>
                                                    )}
                                                    {activeBrief.signalSnapshot.blockedTasks > 0 && (
                                                        <>
                                                            <span>·</span>
                                                            <span className="text-red-600 dark:text-red-400 font-medium">
                                                                {activeBrief.signalSnapshot.blockedTasks} blocked
                                                            </span>
                                                        </>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                        {activeBrief.oneLineForecast && (
                                            <p className="text-xs font-medium text-foreground/90">
                                                Forecast: {activeBrief.oneLineForecast}
                                            </p>
                                        )}
                                    </CardHeader>
                                    <CardContent className="p-5">
                                        <div className="prose dark:prose-invert prose-sm max-w-none">
                                            <Markdown content={activeBrief.markdown} />
                                        </div>
                                    </CardContent>
                                </Card>
                            ) : (
                                <Card className="border-dashed bg-card/50">
                                    <CardContent className="p-8 text-center space-y-3">
                                        <p className="text-sm font-medium">No project brief generated yet.</p>
                                        <p className="text-xs text-muted-foreground max-w-md mx-auto">
                                            Click <strong>Generate Brief</strong> to have Jester synthesize recent activity, tasks, updates, and friction signals into a concise brief.
                                        </p>
                                        <Button
                                            size="sm"
                                            onClick={() => handleGenerateBrief(false)}
                                            disabled={isGeneratingBrief}
                                            className="gap-1.5 mt-1"
                                        >
                                            {isGeneratingBrief ? (
                                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                            ) : (
                                                <Sparkles className="h-3.5 w-3.5" />
                                            )}
                                            Generate First Brief
                                        </Button>
                                    </CardContent>
                                </Card>
                            )}
                        </div>
                    </div>
                )}
            </div>

            {/* ================================================================
                SESSION QUEEN PENDING APPROVALS
                ================================================================ */}
            <div className="space-y-6">
                <h3 className="text-xl font-semibold border-b pb-2 flex items-center gap-2">
                    <AlertCircle className="h-5 w-5 text-amber-500" />
                    Pending Queen Approvals
                </h3>

                {isLoadingQueen ? (
                    <div className="flex justify-center p-8">
                        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                    </div>
                ) : actions.length === 0 ? (
                    <div className="p-8 text-center border rounded-xl bg-card/50 border-dashed">
                        <p className="text-sm text-muted-foreground">No pending recommendations from Queen right now.</p>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {actions.map(action => (
                            <Card key={action.id} className="relative overflow-hidden group border-amber-500/20 shadow-sm transition-all hover:shadow-md">
                                <div className="absolute top-0 left-0 w-1 h-full bg-amber-500"></div>
                                <CardHeader className="pb-3">
                                    <div className="flex justify-between items-start">
                                        <CardTitle className="text-lg leading-tight text-foreground/90">
                                            {action.payload?.title || 'Untitled Action'}
                                        </CardTitle>
                                        <span className="text-xs px-2 py-1 bg-muted rounded-full uppercase tracking-wider font-semibold text-muted-foreground ml-2 shrink-0">
                                            {action.type.replace('_', ' ')}
                                        </span>
                                    </div>
                                    <CardDescription className="pt-2 text-sm">
                                        {action.payload?.description || 'No description provided.'}
                                    </CardDescription>
                                </CardHeader>
                                <CardContent className="pb-4 text-xs text-muted-foreground">
                                    Proposed: {new Date(action.proposedAt as string).toLocaleString()}
                                </CardContent>
                                <CardFooter className="flex justify-end gap-2 bg-muted/30 pt-4">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => handleReject(action.id)}
                                        disabled={processingId === action.id}
                                        className="hover:bg-destructive hover:text-destructive-foreground transition-colors"
                                    >
                                        <XCircle className="w-4 h-4 mr-1.5" />
                                        Reject
                                    </Button>
                                    <Button
                                        size="sm"
                                        onClick={() => handleApprove(action.id)}
                                        disabled={processingId === action.id}
                                        className="bg-primary hover:bg-primary/90 text-primary-foreground"
                                    >
                                        {processingId === action.id ? (
                                            <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
                                        ) : (
                                            <CheckCircle2 className="w-4 h-4 mr-1.5" />
                                        )}
                                        Approve Task
                                    </Button>
                                </CardFooter>
                            </Card>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}
