import type { Provider } from './types.js';

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMCallOptions {
  provider: Provider;
  model: string;
  messages: LLMMessage[];
  timeoutMs?: number;
  onChunk?: (chunk: string) => void;
}

export interface LLMResult {
  text: string;
  tokensUsed: number;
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
  if (provider.type !== 'ollama' && !provider.api_key.trim()) {
    throw new Error(`Chưa nhập API key cho provider "${provider.name}". Mở mục Cấu hình để nhập API key.`);
  }

  const chosenModel = model || provider.default_model;

  if (provider.type === 'gemini') {
    return callGemini(provider, chosenModel, messages, signal, onChunk);
  }
  if (provider.type === 'openai') {
    return callOpenAI(provider, chosenModel, messages, signal, onChunk);
  }
  if (provider.type === 'anthropic') {
    return callAnthropic(provider, chosenModel, messages, signal, onChunk);
  }
  return callOllama(provider, chosenModel, messages, signal, onChunk);
}

async function callGemini(
  provider: Provider,
  model: string,
  messages: LLMMessage[],
  signal: AbortSignal,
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
  onChunk?: (chunk: string) => void
): Promise<LLMResult> {
  const base = cleanBaseUrl(provider.base_url, 'https://api.openai.com/v1');
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${provider.api_key}`,
    },
    body: JSON.stringify({ model, messages, stream: true }),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`OpenAI lỗi (${res.status}): ${errText.slice(0, 300)}`);
  }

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
  onChunk?: (chunk: string) => void
): Promise<LLMResult> {
  const base = cleanBaseUrl(provider.base_url, 'https://api.anthropic.com');
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const chatMessages = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({ role: m.role, content: m.content }));

  const res = await fetch(`${base}/v1/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': provider.api_key,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 4096,
      system: system || undefined,
      messages: chatMessages,
      stream: true,
    }),
    signal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`Anthropic lỗi (${res.status}): ${errText.slice(0, 300)}`);
  }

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
