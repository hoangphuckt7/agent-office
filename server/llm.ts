import type { Provider, ReasoningEffort } from './types.js';
import { callAgyCLI, callCodexCLI, listCLIModels, testCLIConnection } from './cli-provider.js';

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMCallOptions {
  provider: Provider;
  model: string;
  messages: LLMMessage[];
  reasoningEffort?: ReasoningEffort;
  timeoutMs?: number;
  onChunk?: (chunk: string) => void;
}

export interface LLMResult {
  text: string;
  tokensUsed: number;
}

export interface ProviderQuotaSnapshot {
  provider_id: string;
  updated_at: string;
  credits_remaining?: string;
  credits_limit?: string;
  credits_reset?: string;
  rate_remaining?: string;
  rate_limit?: string;
  rate_reset?: string;
  window_label?: string;
}

const quotaCache = new Map<string, ProviderQuotaSnapshot>();

export function getProviderQuotas(): Record<string, ProviderQuotaSnapshot> {
  return Object.fromEntries(quotaCache.entries());
}

export function captureQuotaHeaders(providerId: string, headers: Headers): ProviderQuotaSnapshot | null {
  const g = (k: string) => headers.get(k) ?? undefined;
  const credits_remaining = g('x-credits-remaining');
  const credits_limit = g('x-credits-limit');
  const credits_reset = g('x-credits-reset');

  // Support 9Router 4h headers, OpenAI token/req headers, Anthropic headers
  const rem4h = g('x-ratelimit-remaining-4h');
  const lim4h = g('x-ratelimit-limit-4h');
  const rst4h = g('x-ratelimit-reset-4h');

  const remTok = g('x-ratelimit-remaining-tokens') ?? g('anthropic-ratelimit-tokens-remaining');
  const limTok = g('x-ratelimit-limit-tokens') ?? g('anthropic-ratelimit-tokens-limit');
  const rstTok = g('x-ratelimit-reset-tokens') ?? g('anthropic-ratelimit-tokens-reset');

  const remReq = g('x-ratelimit-remaining-requests') ?? g('anthropic-ratelimit-requests-remaining');
  const limReq = g('x-ratelimit-limit-requests') ?? g('anthropic-ratelimit-requests-limit');

  const rate_remaining = rem4h ?? remTok ?? remReq;
  const rate_limit = lim4h ?? limTok ?? limReq;
  const rate_reset = rst4h ?? rstTok;
  const window_label = rem4h ? '4h' : remTok ? 'tokens' : remReq ? 'requests' : undefined;

  if (!credits_remaining && !rate_remaining) return null;

  const snap: ProviderQuotaSnapshot = {
    provider_id: providerId,
    updated_at: new Date().toISOString(),
    credits_remaining,
    credits_limit,
    credits_reset,
    rate_remaining,
    rate_limit,
    rate_reset,
    window_label,
  };
  quotaCache.set(providerId, snap);
  return snap;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function cleanBaseUrl(url: string, fallback: string): string {
  return (url || fallback).replace(/\/+$/, '');
}

export async function callLLM(opts: LLMCallOptions): Promise<LLMResult> {
  const { provider, model, messages, onChunk } = opts;
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const signal = AbortSignal.timeout(timeoutMs);

  if (!provider.enabled) {
    throw new Error(`Provider "${provider.name}" đang bị tắt.`);
  }
  const noKeyTypes = provider.type === 'ollama' || provider.type === 'codex_cli' || provider.type === 'agy_cli';
  if (!noKeyTypes && !provider.api_key.trim()) {
    throw new Error(`Chưa nhập API key cho provider "${provider.name}". Mở mục Cấu hình để nhập API key.`);
  }

  const chosenModel = model || provider.default_model;
  const effort: ReasoningEffort = opts.reasoningEffort ?? 'default';

  if (provider.type === 'codex_cli') {
    return callCodexCLI(chosenModel, messages, timeoutMs, onChunk, effort);
  }
  if (provider.type === 'agy_cli') {
    return callAgyCLI(chosenModel, messages, timeoutMs, onChunk, effort);
  }
  if (provider.type === 'gemini') {
    return callGemini(provider, chosenModel, messages, signal, effort, onChunk);
  }
  if (provider.type === 'openai') {
    return callOpenAI(provider, chosenModel, messages, signal, effort, onChunk);
  }
  if (provider.type === 'anthropic') {
    return callAnthropic(provider, chosenModel, messages, signal, effort, onChunk);
  }
  return callOllama(provider, chosenModel, messages, signal, onChunk);
}

async function callGemini(
  provider: Provider,
  model: string,
  messages: LLMMessage[],
  signal: AbortSignal,
  effort: ReasoningEffort,
  onChunk?: (chunk: string) => void
): Promise<LLMResult> {
  const base = cleanBaseUrl(provider.base_url, 'https://generativelanguage.googleapis.com');
  const systemText = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const contents = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

  const url = `${base}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(provider.api_key)}`;
  const body: Record<string, unknown> = { contents };
  if (systemText) {
    body.systemInstruction = { parts: [{ text: systemText }] };
  }
  if (effort !== 'default') {
    const thinkingConfig = model.includes('2.5')
      ? { thinkingBudget: effort === 'low' ? 1024 : effort === 'medium' ? 4096 : 16384 }
      : { thinkingLevel: effort.toUpperCase() };
    body.generationConfig = { thinkingConfig };
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`Gemini lỗi (${res.status}): ${errText.slice(0, 300)}`);
  }
  captureQuotaHeaders(provider.id, res.headers);

  let fullText = '';
  let tokensUsed = 0;

  await readSSELines(res, (data) => {
    const parsed = JSON.parse(data);
    const chunk = parsed?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? '').join('') ?? '';
    if (chunk) {
      fullText += chunk;
      onChunk?.(chunk);
    }
    const total = parsed?.usageMetadata?.totalTokenCount;
    if (typeof total === 'number') tokensUsed = total;
  });

  return { text: fullText, tokensUsed: tokensUsed || estimateTokens(fullText) };
}

async function callOpenAI(
  provider: Provider,
  model: string,
  messages: LLMMessage[],
  signal: AbortSignal,
  effort: ReasoningEffort,
  onChunk?: (chunk: string) => void
): Promise<LLMResult> {
  const base = cleanBaseUrl(provider.base_url, 'https://api.openai.com/v1');
  const payload: Record<string, unknown> = { model, messages, stream: true };
  if (effort !== 'default') payload.reasoning_effort = effort;
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${provider.api_key}`,
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`OpenAI lỗi (${res.status}): ${errText.slice(0, 300)}`);
  }
  captureQuotaHeaders(provider.id, res.headers);

  let fullText = '';
  await readSSELines(res, (data) => {
    if (data === '[DONE]') return;
    const parsed = JSON.parse(data);
    const chunk = parsed?.choices?.[0]?.delta?.content ?? '';
    if (chunk) {
      fullText += chunk;
      onChunk?.(chunk);
    }
  });

  return { text: fullText, tokensUsed: estimateTokens(fullText) };
}

async function callAnthropic(
  provider: Provider,
  model: string,
  messages: LLMMessage[],
  signal: AbortSignal,
  effort: ReasoningEffort,
  onChunk?: (chunk: string) => void
): Promise<LLMResult> {
  const base = cleanBaseUrl(provider.base_url, 'https://api.anthropic.com');
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const chatMessages = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({ role: m.role, content: m.content }));

  const payload: Record<string, unknown> = {
    model,
    max_tokens: effort === 'high' ? 16384 : 4096,
    system: system || undefined,
    messages: chatMessages,
    stream: true,
  };
  if (effort !== 'default') {
    payload.thinking = {
      type: 'enabled',
      budget_tokens: effort === 'low' ? 1024 : effort === 'medium' ? 4096 : 10000,
    };
  }

  const res = await fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': provider.api_key,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`Anthropic lỗi (${res.status}): ${errText.slice(0, 300)}`);
  }
  captureQuotaHeaders(provider.id, res.headers);

  let fullText = '';
  await readSSELines(res, (data) => {
    const parsed = JSON.parse(data);
    if (parsed?.type === 'content_block_delta' && parsed?.delta?.text) {
      const chunk = parsed.delta.text as string;
      fullText += chunk;
      onChunk?.(chunk);
    }
  });

  return { text: fullText, tokensUsed: estimateTokens(fullText) };
}

async function callOllama(
  provider: Provider,
  model: string,
  messages: LLMMessage[],
  signal: AbortSignal,
  onChunk?: (chunk: string) => void
): Promise<LLMResult> {
  const base = cleanBaseUrl(provider.base_url, 'http://127.0.0.1:11434');
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages, stream: true }),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`Ollama lỗi (${res.status}): ${errText.slice(0, 300)}`);
  }

  let fullText = '';
  let tokensUsed = 0;
  const reader = res.body?.getReader();
  if (!reader) return { text: '', tokensUsed: 0 };

  const decoder = new TextDecoder();
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parsed = JSON.parse(trimmed);
      const chunk = parsed?.message?.content ?? '';
      if (chunk) {
        fullText += chunk;
        onChunk?.(chunk);
      }
      if (parsed?.done && typeof parsed?.eval_count === 'number') {
        tokensUsed = (parsed.prompt_eval_count ?? 0) + parsed.eval_count;
      }
    }
  }

  return { text: fullText, tokensUsed: tokensUsed || estimateTokens(fullText) };
}

async function readSSELines(res: Response, onData: (data: string) => void) {
  const reader = res.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buf = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data) continue;
      try {
        onData(data);
      } catch {
        // Skip partial/malformed SSE frames
      }
    }
  }
}

export async function listProviderModels(provider: Pick<Provider, 'type' | 'base_url' | 'api_key'>): Promise<string[]> {
  if (provider.type === 'codex_cli' || provider.type === 'agy_cli') {
    return await listCLIModels(provider.type);
  }
  const signal = AbortSignal.timeout(15_000);

  if (provider.type === 'ollama') {
    const base = cleanBaseUrl(provider.base_url, 'http://127.0.0.1:11434');
    const res = await fetch(`${base}/api/tags`, { signal });
    if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
    const json = (await res.json()) as { models?: Array<{ name: string }> };
    return (json.models ?? []).map((m) => m.name).sort();
  }

  if (!provider.api_key.trim()) {
    throw new Error('Cần nhập API Key trước khi tải danh sách model.');
  }

  if (provider.type === 'gemini') {
    const base = cleanBaseUrl(provider.base_url, 'https://generativelanguage.googleapis.com');
    const res = await fetch(`${base}/v1beta/models?key=${encodeURIComponent(provider.api_key)}&pageSize=100`, { signal });
    if (!res.ok) {
      const err = await res.text().catch(() => res.statusText);
      throw new Error(`Gemini (${res.status}): ${err.slice(0, 200)}`);
    }
    const json = (await res.json()) as {
      models?: Array<{ name: string; supportedGenerationMethods?: string[] }>;
    };
    return (json.models ?? [])
      .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => m.name.replace(/^models\//, ''))
      .sort();
  }

  if (provider.type === 'openai') {
    const base = cleanBaseUrl(provider.base_url, 'https://api.openai.com/v1');
    const res = await fetch(`${base}/models`, {
      headers: { Authorization: `Bearer ${provider.api_key}` },
      signal,
    });
    if (!res.ok) {
      const err = await res.text().catch(() => res.statusText);
      throw new Error(`OpenAI (${res.status}): ${err.slice(0, 200)}`);
    }
    const json = (await res.json()) as { data?: Array<{ id: string }> };
    return (json.data ?? []).map((m) => m.id).sort();
  }

  // Anthropic
  const base = cleanBaseUrl(provider.base_url, 'https://api.anthropic.com');
  const res = await fetch(`${base}/v1/models`, {
    headers: {
      'x-api-key': provider.api_key,
      'anthropic-version': '2023-06-01',
    },
    signal,
  });
  if (!res.ok) {
    const err = await res.text().catch(() => res.statusText);
    throw new Error(`Anthropic (${res.status}): ${err.slice(0, 200)}`);
  }
  const json = (await res.json()) as { data?: Array<{ id: string }> };
  return (json.data ?? []).map((m) => m.id).sort();
}

export async function testProviderConnection(provider: Provider): Promise<{ ok: boolean; message: string }> {
  try {
    if (provider.type === 'codex_cli' || provider.type === 'agy_cli') {
      return await testCLIConnection(provider.type);
    }
    if (provider.type === 'ollama') {
      const base = cleanBaseUrl(provider.base_url, 'http://127.0.0.1:11434');
      const res = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return { ok: false, message: `HTTP ${res.status}` };
      const json = (await res.json()) as { models?: { name: string }[] };
      const count = json.models?.length ?? 0;
      return { ok: true, message: `Kết nối Ollama OK (${count} model sẵn có)` };
    }
    const result = await callLLM({
      provider: { ...provider, enabled: 1 },
      model: provider.default_model,
      messages: [{ role: 'user', content: 'Trả lời đúng 1 chữ: OK' }],
      timeoutMs: 15_000,
    });
    return { ok: true, message: `Kết nối thành công: "${result.text.trim().slice(0, 40)}"` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
