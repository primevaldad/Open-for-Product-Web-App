'use server';

import { adminDb } from '@/lib/firebase.server';
import { getAuthenticatedUser } from '@/lib/session.server';
import { PlatformConfig, User, DecisionModel, ValueFlowBucket, FinancialSnapshot, ProjectGovernanceConfig } from '@/lib/types';
import { FieldValue } from 'firebase-admin/firestore';

export async function getPlatformConfigAction(): Promise<{ success: boolean; data?: PlatformConfig; error?: string }> {
    try {
        const currentUser = await getAuthenticatedUser();
        if (!currentUser) return { success: false, error: 'Not authenticated' };

        const doc = await adminDb.collection('platform_config').doc('global_settings').get();
        const defaultGovernance = {
            decisionModel: 'project_lead_advisory' as DecisionModel,
            valueFlow: [
                { id: "contributors", label: "Contributors", percentage: 75, description: "Value distributed to people doing project work." },
                { id: "commons", label: "Community Commons", percentage: 15, description: "Shared project/ecosystem capacity: reusable assets, tools, documentation, templates, education, and community support." },
                { id: "long_term_stake", label: "Long-Term Stake", percentage: 10, description: "Reserved for long-term project alignment, sustainability, or future ownership/stake logic." }
            ] as ValueFlowBucket[],
            financialSnapshot: {
                creditOnHand: 0,
                neededForNextTasks: 0,
                alreadyDedicated: 0,
                remainingNeed: 0
            } as FinancialSnapshot
        };

        if (!doc.exists) {
            // Return defaults if it doesn't exist
            return {
                success: true,
                data: {
                    id: 'global_settings',
                    activeAiModel: 'gemini-3.5-flash-lite',
                    defaultFeaturesEnabled: {
                        jester: false,
                        queen: false,
                    },
                    projectOverrides: {},
                    adminUserIds: [],
                    defaultGovernance
                }
            };
        }
        
        const data = doc.data() as PlatformConfig;
        if (!data.defaultGovernance) {
            data.defaultGovernance = defaultGovernance;
        }
        return { success: true, data: JSON.parse(JSON.stringify(data)) };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
}

export async function updatePlatformConfigAction(config: PlatformConfig): Promise<{ success: boolean; error?: string }> {
    try {
        const currentUser = await getAuthenticatedUser();
        if (!currentUser) return { success: false, error: 'Not authenticated' };

        if (currentUser.role !== 'admin') {
            return { success: false, error: 'Unauthorized. You are not a platform admin.' };
        }

        const docRef = adminDb.collection('platform_config').doc('global_settings');
        await docRef.set(config, { merge: true });
        // Ensure removed keys in projectOverrides are actually deleted rather than kept by merge
        await docRef.update({ projectOverrides: config.projectOverrides || {} });
        
        if (config.defaultGovernance) {
            await cascadeGlobalGovernanceUpdates(config.defaultGovernance);
        }

        return { success: true };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
}

export async function getAllUsersForAdminAction(): Promise<{ success: boolean; data?: User[]; error?: string }> {
    try {
        const currentUser = await getAuthenticatedUser();
        if (!currentUser) return { success: false, error: 'Not authenticated' };

        if (currentUser.role !== 'admin') {
            return { success: false, error: 'Unauthorized' };
        }

        const snapshot = await adminDb.collection('users').get();
        const users = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        return { success: true, data: JSON.parse(JSON.stringify(users)) as User[] };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
}

export async function getProjectsForAdminAction(): Promise<{
    success: boolean;
    data?: Array<{ id: string; name: string; status?: string }>;
    error?: string;
}> {
    try {
        const currentUser = await getAuthenticatedUser();
        if (!currentUser) return { success: false, error: 'Not authenticated' };

        if (currentUser.role !== 'admin') {
            return { success: false, error: 'Unauthorized' };
        }

        const snapshot = await adminDb.collection('projects').get();
        const projects = snapshot.docs
            .map(doc => {
                const d = doc.data();
                return {
                    id: doc.id,
                    name: d.name || d.title || 'Untitled Project',
                    status: d.status || 'draft',
                };
            })
            .sort((a, b) => a.name.localeCompare(b.name));

        return { success: true, data: projects };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
}

export async function setUserAdminStatusAction(targetUserId: string, isAdmin: boolean): Promise<{ success: boolean; error?: string }> {
    try {
        const currentUser = await getAuthenticatedUser();
        if (!currentUser) return { success: false, error: 'Not authenticated' };

        if (currentUser.role !== 'admin') {
            return { success: false, error: 'Unauthorized' };
        }

        if (targetUserId === currentUser.id && !isAdmin) {
            return { success: false, error: 'You cannot remove admin status from yourself.' };
        }

        await adminDb.collection('users').doc(targetUserId).set({
            role: isAdmin ? 'admin' : FieldValue.delete()
        }, { merge: true });

        return { success: true };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
}

export async function cascadeGovernanceUpdates(parentProjectId: string, parentConfig: ProjectGovernanceConfig) {
    try {
        const querySnapshot = await adminDb.collection('projects')
            .where('governanceConfig.source', '==', 'inherited')
            .where('governanceConfig.parentProjectId', '==', parentProjectId)
            .get();

        const promises = querySnapshot.docs.map(async (doc) => {
            const childData = doc.data();
            const childConfig = childData.governanceConfig as ProjectGovernanceConfig;
            
            if (childConfig) {
                childConfig.parentProjectTitle = parentConfig.parentProjectTitle || 'Parent Project';
                childConfig.decisionModel = parentConfig.decisionModel;
                childConfig.valueFlow = parentConfig.valueFlow.map(b => ({ ...b }));
                if (parentConfig.financialSnapshot) {
                    childConfig.financialSnapshot = { ...parentConfig.financialSnapshot };
                }
                childConfig.updatedAt = new Date().toISOString();
                childConfig.updatedBy = 'system_cascade';

                // Save and recurse cascade
                await adminDb.collection('projects').doc(doc.id).update({
                    governanceConfig: childConfig
                });
                await cascadeGovernanceUpdates(doc.id, childConfig);
            }
        });

        await Promise.all(promises);
    } catch (err) {
        console.error("Failed to cascade governance updates for parent: ", parentProjectId, err);
    }
}

export async function cascadeGlobalGovernanceUpdates(globalConfig: NonNullable<PlatformConfig['defaultGovernance']>) {
    try {
        const querySnapshot = await adminDb.collection('projects')
            .where('governanceConfig.source', '==', 'inherited')
            .where('governanceConfig.parentProjectId', '==', 'platform_default')
            .get();

        const promises = querySnapshot.docs.map(async (doc) => {
            const childData = doc.data();
            const childConfig = childData.governanceConfig as ProjectGovernanceConfig;
            
            if (childConfig) {
                childConfig.parentProjectTitle = 'Open for Product';
                childConfig.decisionModel = globalConfig.decisionModel;
                childConfig.valueFlow = globalConfig.valueFlow.map(b => ({ ...b }));
                if (globalConfig.financialSnapshot) {
                    childConfig.financialSnapshot = { ...globalConfig.financialSnapshot };
                }
                childConfig.updatedAt = new Date().toISOString();
                childConfig.updatedBy = 'system_cascade';

                await adminDb.collection('projects').doc(doc.id).update({
                    governanceConfig: childConfig
                });
                // Recurse to any child of this child project
                await cascadeGovernanceUpdates(doc.id, childConfig);
            }
        });

        await Promise.all(promises);
    } catch (err) {
        console.error("Failed to cascade global platform governance updates: ", err);
    }
}

export async function getWebhookEventsAction(limitCount = 50, lastProcessedAt?: string): Promise<{ success: boolean; data?: any[]; hasMore?: boolean; error?: string }> {
    try {
        const currentUser = await getAuthenticatedUser();
        if (!currentUser || currentUser.role !== 'admin') {
            return { success: false, error: 'Unauthorized' };
        }

        let query = adminDb.collection('processed_webhook_events')
            .orderBy('processedAt', 'desc')
            .limit(limitCount);

        if (lastProcessedAt) {
            query = query.startAfter(lastProcessedAt);
        }

        const snapshot = await query.get();
        const events = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

        return { 
            success: true, 
            data: events,
            hasMore: snapshot.docs.length === limitCount
        };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
}

export async function getPaymentDiagnosticsAction(limitCount = 50): Promise<{ 
    success: boolean; 
    deliveryFailures?: any[]; 
    stuckContributions?: any[]; 
    error?: string;
}> {
    try {
        const currentUser = await getAuthenticatedUser();
        if (!currentUser || currentUser.role !== 'admin') {
            return { success: false, error: 'Unauthorized' };
        }

        // 1. Fetch webhook delivery failures
        const failuresSnap = await adminDb.collection('webhook_delivery_failures')
            .orderBy('timestamp', 'desc')
            .limit(limitCount)
            .get();
        const deliveryFailures = failuresSnap.docs.map(doc => ({ id: doc.id, ...doc.data() }));

        // 2. Fetch stuck contributions (pending_checkout or failed)
        const stuckSnap = await adminDb.collectionGroup('fundingContributions')
            .where('status', 'in', ['pending_checkout', 'failed'])
            .orderBy('createdAt', 'desc')
            .limit(limitCount)
            .get();
        const stuckContributions = stuckSnap.docs.map(doc => ({ id: doc.id, ...doc.data() }));

        return { 
            success: true, 
            deliveryFailures,
            stuckContributions
        };
    } catch (e: any) {
        return { success: false, error: e.message };
    }
}
