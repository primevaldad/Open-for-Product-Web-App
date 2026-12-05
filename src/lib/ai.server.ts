import 'server-only';
import { GoogleGenerativeAI } from '@google/generative-ai';
import { z } from 'zod';
import { adminDb } from '@/lib/firebase.server';
import { resolveGeminiModel, type PromptTemplateId } from '@/lib/ai/prompt-templates';
import type { AiCallLog } from '@/lib/types';

function getGeminiClient(): GoogleGenerativeAI | null {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (!apiKey) {
    return null;
  }
  return new GoogleGenerativeAI(apiKey);
}

/**
 * Redacts obvious PII (such as email addresses) before writing prompt/response summaries to ai_call_logs.
 */
export function redactForAiLog(text: string, maxLength = 4000): string {
  const redacted = text.replace(
    /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
    '[EMAIL_REDACTED]'
  );
  if (redacted.length <= maxLength) return redacted;
  return `${redacted.slice(0, maxLength)}... [truncated]`;
}

/**
 * Generates an embedding vector for the given text using gemini-embedding-001.
 * Returns null if the API key is missing or the API call fails.
 */
export async function generateProjectEmbedding(text: string): Promise<number[] | null> {
  const genAI = getGeminiClient();
  if (!genAI || !text.trim()) return null;

  try {
    const model = genAI.getGenerativeModel({ model: 'gemini-embedding-001' });
    const result = await model.embedContent({
      content: { role: 'user', parts: [{ text }] },
      outputDimensionality: 768,
    } as any);
    return result.embedding.values;
  } catch (error) {
    console.error('Failed to generate embedding:', error);
    return null;
  }
}

export interface GenerateStructuredAiParams<T extends z.ZodTypeAny> {
  configuredModel?: string;
  promptTemplateId: PromptTemplateId;
  systemInstruction: string;
  userPrompt: string;
  schema: T;
  projectId?: string;
  queenActionId?: string;
  triggeredBy: 'queen' | 'jester' | 'user';
}

export interface GenerateStructuredAiResult<TOutput> {
  success: boolean;
  data?: TOutput;
  model: string;
  aiCallLogId?: string;
  error?: string;
}

/**
 * Shared server-side AI execution & audit logging wrapper for the AI tool suite (Jester, Queen, etc.).
 * Pass 1 supports Gemini via @google/generative-ai; future providers (e.g. Perplexity Computer)
 * can plug into the provider switch below without changing callers.
 */
export async function generateStructuredAi<T extends z.ZodTypeAny>({
  configuredModel,
  promptTemplateId,
  systemInstruction,
  userPrompt,
  schema,
  projectId,
  queenActionId,
  triggeredBy,
}: GenerateStructuredAiParams<T>): Promise<GenerateStructuredAiResult<z.infer<T>>> {
  const { provider, model } = resolveGeminiModel(configuredModel);
  const logRef = adminDb.collection('ai_call_logs').doc();
  const createdAt = new Date().toISOString();

  const writeAuditLog = async (
    status: AiCallLog['status'],
    responseText: string
  ) => {
    try {
      const logEntry: AiCallLog = {
        id: logRef.id,
        ...(projectId ? { projectId } : {}),
        ...(queenActionId ? { queenActionId } : {}),
        triggeredBy,
        promptTemplateId,
        promptFull: redactForAiLog(`[SYSTEM]\n${systemInstruction}\n\n[USER]\n${userPrompt}`),
        model,
        response: redactForAiLog(responseText),
        status,
        createdAt,
      };
      await logRef.set(logEntry);
    } catch (logErr) {
      console.error('Failed to write ai_call_logs entry:', logErr);
    }
  };

  if (provider === 'perplexity-computer') {
    const msg =
      'Perplexity Computer provider is not configured yet. Switch Active AI Model to Gemini 2.5 Flash or Gemini 2.5 Pro in Platform Admin.';
    await writeAuditLog('error', msg);
    return { success: false, model, aiCallLogId: logRef.id, error: msg };
  }

  const genAI = getGeminiClient();
  if (!genAI) {
    const msg =
      'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY to .env.local (local) or Firebase App Hosting secrets (production).';
    await writeAuditLog('error', msg);
    return { success: false, model, aiCallLogId: logRef.id, error: msg };
  }

  try {
    const generativeModel = genAI.getGenerativeModel({
      model,
      systemInstruction,
      generationConfig: {
        responseMimeType: 'application/json',
      },
    });

    const result = await generativeModel.generateContent(userPrompt);
    const rawText = result.response.text();

    if (!rawText || !rawText.trim()) {
      await writeAuditLog('error', 'Empty response from AI model.');
      return {
        success: false,
        model,
        aiCallLogId: logRef.id,
        error: 'The AI model returned an empty response.',
      };
    }

    // Strip accidental markdown fences if any model includes them
    const cleaned = rawText
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(cleaned);
    } catch (parseErr: any) {
      await writeAuditLog('partial', rawText);
      return {
        success: false,
        model,
        aiCallLogId: logRef.id,
        error: `AI returned invalid JSON: ${parseErr.message}`,
      };
    }

    const validation = schema.safeParse(parsedJson);
    if (!validation.success) {
      await writeAuditLog('partial', rawText);
      return {
        success: false,
        model,
        aiCallLogId: logRef.id,
        error: 'AI output did not match the expected brief schema.',
      };
    }

    await writeAuditLog('ok', rawText);
    return {
      success: true,
      data: validation.data,
      model,
      aiCallLogId: logRef.id,
    };
  } catch (error: any) {
    const errMsg = error?.message || 'Unexpected error calling Gemini API.';
    console.error(`AI call failed (${promptTemplateId}, ${model}):`, error);
    await writeAuditLog('error', errMsg);
    return {
      success: false,
      model,
      aiCallLogId: logRef.id,
      error: errMsg,
    };
  }
}
