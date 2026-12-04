import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { LLMMessage, LLMResult } from './llm.js';
import type { ReasoningEffort } from './types.js';

export interface CLIQuotaWindow {
  used_percent: number;
  window_minutes: number;
  resets_at: number | null; // unix seconds
  disabled?: boolean;
}

export interface CLIQuotaInfo {
  cli: 'codex_cli' | 'agy_cli';
  id: string;
  label: string;
  installed: boolean;
  plan_type?: string;
  primary?: CLIQuotaWindow; // e.g. 300 min (5h)
  secondary?: CLIQuotaWindow; // e.g. 10080 min (7d)
  updated_at?: string;
  note?: string;
}

const CODEX_MODELS = [
  'gpt-5.3-codex',
  'gpt-5.2-codex',
  'gpt-5.1-codex',
  'gpt-5.1-codex-mini',
  'gpt-5-codex',
  'o3',
  'gpt-4.1',
];

const AGY_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'claude-sonnet-4-5',
];

function buildPromptText(messages: LLMMessage[]): string {
  const sys = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const turns = messages
    .filter((m) => m.role !== 'system')
    .map((m) => `${m.role === 'assistant' ? 'Trợ lý' : 'Yêu cầu'}:\n${m.content}`)
    .join('\n\n');
  return sys ? `${sys}\n\n---\n\n${turns}` : turns;
}

function runSpawn(
  bin: string,
  args: string[],
  stdinText: string | null,
  timeoutMs: number,
  onChunk?: (chunk: string) => void
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error(`CLI "${bin}" quá thời gian (${Math.round(timeoutMs / 1000)}s).`));
      }
    }, timeoutMs);

    child.stdout.on('data', (buf: Buffer) => {
      const s = buf.toString('utf8');
      stdout += s;
      onChunk?.(s);
    });
    child.stderr.on('data', (buf: Buffer) => {
      stderr += buf.toString('utf8');
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(new Error(`Không chạy được "${bin}": ${err.message}`));
      }
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        resolve({ code: code ?? 1, stdout, stderr });
      }
    });

    if (stdinText !== null) {
      child.stdin.write(stdinText);
    }
    child.stdin.end();
  });
}

export async function callCodexCLI(
  model: string,
  messages: LLMMessage[],
  timeoutMs = 120_000,
  onChunk?: (chunk: string) => void,
  reasoningEffort: ReasoningEffort = 'default'
): Promise<LLMResult> {
  const prompt = buildPromptText(messages);
  const outFile = join(tmpdir(), `ao-codex-${randomUUID().slice(0, 8)}.txt`);
  const args = ['exec', '--skip-git-repo-check', '--sandbox', 'read-only', '-o', outFile];
  if (model.trim()) args.push('-m', model.trim());
  if (reasoningEffort !== 'default') args.push('-c', `model_reasoning_effort="${reasoningEffort}"`);
  args.push('-');

  try {
    const res = await runSpawn('codex', args, prompt, timeoutMs);
    let text = '';
    if (existsSync(outFile)) {
      text = readFileSync(outFile, 'utf8').trim();
    }
    if (!text) text = res.stdout.trim();

    if (res.code !== 0 && !text) {
      throw new Error(`Codex CLI lỗi (${res.code}): ${(res.stderr || res.stdout).slice(0, 300)}`);
    }
    if (text) onChunk?.(text);
    return { text, tokensUsed: Math.max(1, Math.ceil((prompt.length + text.length) / 4)) };
  } finally {
    try {
      if (existsSync(outFile)) unlinkSync(outFile);
    } catch {
      // ignore temp cleanup error
    }
  }
}

export async function callAgyCLI(
  model: string,
  messages: LLMMessage[],
  timeoutMs = 120_000,
  onChunk?: (chunk: string) => void,
  reasoningEffort: ReasoningEffort = 'default'
): Promise<LLMResult> {
  const prompt = buildPromptText(messages);
  const args = ['--print', '--output-format', 'text', '--disable-slash-commands'];
  if (model.trim()) args.push('--model', model.trim());
  if (reasoningEffort !== 'default') args.push('--effort', reasoningEffort);
  args.push(prompt);

  const res = await runSpawn('agy', args, null, timeoutMs, onChunk);
  const text = res.stdout.trim();
  if (res.code !== 0 && !text) {
    throw new Error(`Antigravity CLI lỗi (${res.code}): ${(res.stderr || res.stdout).slice(0, 300)}`);
  }
  return { text, tokensUsed: Math.max(1, Math.ceil((prompt.length + text.length) / 4)) };
}

export async function testCLIConnection(type: 'codex_cli' | 'agy_cli'): Promise<{ ok: boolean; message: string }> {
  const bin = type === 'codex_cli' ? 'codex' : 'agy';
  try {
    const res = await runSpawn(bin, ['--version'], null, 8000);
    const out = (res.stdout || res.stderr).trim().split(/\r?\n/)[0] ?? '';
    if (res.code === 0) {
      return { ok: true, message: `Tìm thấy ${bin}: ${out || 'OK'}` };
    }
    return { ok: false, message: `${bin} thoát mã ${res.code}: ${out.slice(0, 120)}` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export async function listCLIModels(type: 'codex_cli' | 'agy_cli'): Promise<string[]> {
  if (type === 'agy_cli') {
    try {
      const res = await runSpawn('agy', ['models'], null, 15_000);
      const parsed = res.stdout
        .split(/\r?\n/)
        .map((l) => l.trim().split('\t')[0]?.trim())
        .filter((x): x is string => Boolean(x) && /^[a-z0-9._-]+$/i.test(x));
      if (parsed.length > 0) return parsed;
    } catch {
      // fall through to fallback list
    }
    return [...AGY_MODELS];
  }

  // Codex CLI: read real models from ~/.codex/models_cache.json + active model from config.toml
  const models: string[] = [];
  try {
    const cachePath = join(homedir(), '.codex', 'models_cache.json');
    if (existsSync(cachePath)) {
      const json = JSON.parse(readFileSync(cachePath, 'utf8')) as {
        models?: Array<{ slug?: string; visibility?: string }>;
      };
      for (const m of json.models ?? []) {
        if (m.slug && m.visibility === 'list' && !models.includes(m.slug)) {
          models.push(m.slug);
        }
      }
    }
  } catch {
    // ignore malformed cache
  }
  try {
    const cfgPath = join(homedir(), '.codex', 'config.toml');
    if (existsSync(cfgPath)) {
      const cfg = readFileSync(cfgPath, 'utf8');
      const m = cfg.match(/^\s*model\s*=\s*"([^"]+)"/m);
      if (m && m[1] && !models.includes(m[1])) models.unshift(m[1]);
    }
  } catch {
    // ignore
  }
  return models.length > 0 ? models : [...CODEX_MODELS];
}

export function parseCodexRateLimitLine(line: string): {
  plan_type?: string;
  primary?: CLIQuotaWindow;
  secondary?: CLIQuotaWindow;
  timestamp?: string;
} | null {
  if (!line.includes('rate_limits')) return null;
  try {
    const obj = JSON.parse(line) as {
      timestamp?: string;
      payload?: {
        rate_limits?: {
          plan_type?: string;
          primary?: { used_percent?: number; window_minutes?: number; resets_at?: number };
          secondary?: { used_percent?: number; window_minutes?: number; resets_at?: number };
        };
      };
    };
    const rl = obj?.payload?.rate_limits;
    if (!rl || (!rl.primary && !rl.secondary)) return null;
    return {
      timestamp: obj.timestamp,
      plan_type: rl.plan_type,
      primary:
        rl.primary && typeof rl.primary.used_percent === 'number'
          ? {
              used_percent: rl.primary.used_percent,
              window_minutes: rl.primary.window_minutes ?? 300,
              resets_at: typeof rl.primary.resets_at === 'number' ? rl.primary.resets_at : null,
            }
          : undefined,
      secondary:
        rl.secondary && typeof rl.secondary.used_percent === 'number'
          ? {
              used_percent: rl.secondary.used_percent,
              window_minutes: rl.secondary.window_minutes ?? 10080,
              resets_at: typeof rl.secondary.resets_at === 'number' ? rl.secondary.resets_at : null,
            }
          : undefined,
    };
  } catch {
    return null;
  }
}

function collectRecentJsonl(root: string, depth: number, out: Array<{ path: string; mtime: number }>) {
  if (depth < 0 || !existsSync(root)) return;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = join(root, e.name);
    if (e.isDirectory()) {
      collectRecentJsonl(full, depth - 1, out);
    } else if (e.isFile() && e.name.endsWith('.jsonl')) {
      try {
        out.push({ path: full, mtime: statSync(full).mtimeMs });
      } catch {
        // ignore
      }
    }
  }
}

export function readCodexQuota(sessionsDir?: string): CLIQuotaInfo | null {
  const dir = sessionsDir ?? join(homedir(), '.codex', 'sessions');
  if (!existsSync(dir)) return null;

  const files: Array<{ path: string; mtime: number }> = [];
  collectRecentJsonl(dir, 4, files);
  files.sort((a, b) => b.mtime - a.mtime);

  let best: { tsMs: number; info: CLIQuotaInfo } | null = null;
  const nowSec = Math.floor(Date.now() / 1000);
  const normalizeWindow = (w?: CLIQuotaWindow): CLIQuotaWindow | undefined => {
    if (!w) return undefined;
    if (w.resets_at && w.resets_at <= nowSec) {
      return { ...w, used_percent: 0 };
    }
    return w;
  };

  for (const f of files.slice(0, 12)) {
    try {
      const content = readFileSync(f.path, 'utf8');
      const lines = content.split(/\r?\n/);
      for (let i = lines.length - 1; i >= 0; i--) {
        const parsed = parseCodexRateLimitLine(lines[i]);
        if (parsed) {
          const tsMs = parsed.timestamp ? Date.parse(parsed.timestamp) : f.mtime;
          if (!best || tsMs > best.tsMs) {
            best = {
              tsMs,
              info: {
                cli: 'codex_cli',
                id: 'codex_cli',
                label: 'Codex CLI',
                installed: true,
                plan_type: parsed.plan_type,
                primary: normalizeWindow(parsed.primary),
                secondary: normalizeWindow(parsed.secondary),
                updated_at: parsed.timestamp,
              },
            };
          }
          break; // latest rate_limits inside this file found
        }
      }
    } catch {
      // ignore unreadable file
    }
  }
  return best?.info ?? null;
}

export function parseAgyUsageJson(raw: string): CLIQuotaInfo[] {
  const jsonStart = raw.indexOf('{');
  if (jsonStart < 0) return [];
  try {
    const parsed = JSON.parse(raw.slice(jsonStart)) as {
      command?: {
        data?: {
          groups?: Array<{
            name?: string;
            buckets?: Array<{
              window?: string;
              remaining_fraction?: number;
              reset_time?: string;
              disabled?: boolean;
            }>;
          }>;
        };
      };
    };
    const groups = parsed?.command?.data?.groups ?? [];
    const nowIso = new Date().toISOString();
    return groups.map((g, idx) => {
      const b5h = g.buckets?.find((b) => b.window === '5h');
      const bWk = g.buckets?.find((b) => b.window === 'weekly');
      const toWindow = (
        b: { remaining_fraction?: number; reset_time?: string; disabled?: boolean } | undefined,
        minutes: number
      ): CLIQuotaWindow | undefined => {
        if (!b) return undefined;
        const rem = typeof b.remaining_fraction === 'number' ? b.remaining_fraction : 1;
        const used_percent = b.disabled ? 100 : Math.max(0, Math.min(100, Math.round((1 - rem) * 100)));
        const resets_at = b.reset_time ? Math.floor(Date.parse(b.reset_time) / 1000) : null;
        return {
          used_percent,
          window_minutes: minutes,
          resets_at: resets_at && Number.isFinite(resets_at) ? resets_at : null,
          disabled: Boolean(b.disabled),
        };
      };
      return {
        cli: 'agy_cli',
        id: `agy_cli_${idx}`,
        label: `Antigravity · ${g.name ?? 'Models'}`,
        installed: true,
        primary: toWindow(b5h, 300),
        secondary: toWindow(bWk, 10080),
        updated_at: nowIso,
      };
    });
  } catch {
    return [];
  }
}

let agyCache: { items: CLIQuotaInfo[]; fetchedAt: number } = { items: [], fetchedAt: 0 };
let agyFetching: Promise<CLIQuotaInfo[]> | null = null;

export async function readAgyQuotas(force = false): Promise<CLIQuotaInfo[]> {
  const ageMs = Date.now() - agyCache.fetchedAt;
  if (!force && agyCache.items.length > 0 && ageMs < 60_000) {
    return agyCache.items;
  }
  if (!agyFetching) {
    agyFetching = runSpawn('agy', ['usage', '--json'], null, 15_000)
      .then((res) => {
        const items = parseAgyUsageJson(res.stdout);
        if (items.length > 0) {
          agyCache = { items, fetchedAt: Date.now() };
        }
        return agyCache.items;
      })
      .catch(() => agyCache.items)
      .finally(() => {
        agyFetching = null;
      });
  }
  return agyFetching;
}

export function getCLIQuotas(): CLIQuotaInfo[] {
  const list: CLIQuotaInfo[] = [];
  const codex = readCodexQuota();
  if (codex) list.push(codex);
  // Trigger background refresh for agy if cache is empty/stale so /api/state stays instant
  if (Date.now() - agyCache.fetchedAt > 60_000) {
    void readAgyQuotas();
  }
  list.push(...agyCache.items);
  return list;
}

export async function getCLIQuotasFresh(): Promise<CLIQuotaInfo[]> {
  const list: CLIQuotaInfo[] = [];
  const codex = readCodexQuota();
  if (codex) list.push(codex);
  const agy = await readAgyQuotas(false);
  list.push(...agy);
  return list;
}
