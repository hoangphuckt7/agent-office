import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

export type ToolName = 'fetch_url' | 'list_files' | 'read_file' | 'write_file';

export const AVAILABLE_TOOLS: Array<{ id: ToolName; label: string; desc: string }> = [
  { id: 'fetch_url', label: 'fetch_url', desc: 'Đọc nội dung văn bản từ URL web' },
  { id: 'list_files', label: 'list_files', desc: 'Liệt kê file trong thư mục workspace' },
  { id: 'read_file', label: 'read_file', desc: 'Đọc file trong thư mục workspace' },
  { id: 'write_file', label: 'write_file', desc: 'Ghi/lưu file vào thư mục workspace' },
];

export function getWorkspaceRoot(): string {
  const root = resolve(process.env.OFFICE_WORKSPACE_DIR ?? join(process.cwd(), 'workspace'));
  mkdirSync(root, { recursive: true });
  return root;
}

function safeWorkspacePath(relPath: string): string {
  const root = getWorkspaceRoot();
  const cleaned = (relPath || '.').trim().replace(/^[/\\]+/, '');
  const full = resolve(root, cleaned || '.');
  const rel = relative(root, full);
  if (rel.startsWith('..') || resolve(root, rel) !== full) {
    throw new Error('Đường dẫn không hợp lệ: không được phép truy cập ra ngoài thư mục workspace.');
  }
  return full;
}

function isBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h === '::1' || h.endsWith('.local')) return true;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(h)) return true;
  return false;
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function runTool(
  name: ToolName,
  args: string[],
  allowed: string[]
): Promise<{ ok: boolean; output: string }> {
  if (!allowed.includes(name)) {
    return { ok: false, output: `Agent không được cấp quyền dùng tool "${name}".` };
  }

  try {
    if (name === 'fetch_url') {
      const rawUrl = (args[0] ?? '').trim();
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, output: 'Chỉ hỗ trợ URL http:// hoặc https://' };
      }
      if (isBlockedHost(parsed.hostname)) {
        return { ok: false, output: 'Bị chặn truy cập địa chỉ nội bộ / localhost.' };
      }
      const res = await fetch(parsed.toString(), {
        headers: { 'User-Agent': 'AgentOffice/0.1' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return { ok: false, output: `HTTP ${res.status} khi tải ${rawUrl}` };
      const text = await res.text();
      const ct = res.headers.get('content-type') ?? '';
      const clean = ct.includes('html') ? stripHtml(text) : text.trim();
      return { ok: true, output: clean.slice(0, 8000) || '(Trang trống)' };
    }

    if (name === 'list_files') {
      const dir = safeWorkspacePath(args[0] ?? '.');
      const entries = readdirSync(dir, { withFileTypes: true }).slice(0, 100);
      if (entries.length === 0) return { ok: true, output: '(Thư mục workspace đang trống)' };
      const lines = entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
      return { ok: true, output: lines.join('\n') };
    }

    if (name === 'read_file') {
      const file = safeWorkspacePath(args[0] ?? '');
      const st = statSync(file);
      if (st.isDirectory()) return { ok: false, output: 'Đường dẫn là thư mục, không phải file.' };
      const content = readFileSync(file, 'utf8');
      return { ok: true, output: content.slice(0, 12_000) };
    }

    if (name === 'write_file') {
      const targetRel = (args[0] ?? '').trim();
      if (!targetRel) return { ok: false, output: 'Thiếu đường dẫn file cần ghi.' };
      const content = args.slice(1).join('|');
      const full = safeWorkspacePath(targetRel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content, 'utf8');
      return { ok: true, output: `Đã ghi file thành công: workspace/${targetRel} (${content.length} ký tự)` };
    }

    return { ok: false, output: `Tool không hỗ trợ: ${name}` };
  } catch (err) {
    return { ok: false, output: err instanceof Error ? err.message : String(err) };
  }
}

export function buildToolInstructions(allowed: string[]): string {
  if (!allowed || allowed.length === 0) return '';
  const specs: string[] = [];
  if (allowed.includes('fetch_url')) specs.push('- [[TOOL:fetch_url|https://...]] → tải & đọc văn bản từ trang web');
  if (allowed.includes('list_files')) specs.push('- [[TOOL:list_files|thư_mục_con]] → liệt kê file trong workspace (để "." cho thư mục gốc)');
  if (allowed.includes('read_file')) specs.push('- [[TOOL:read_file|đường_dẫn_file]] → đọc nội dung file trong workspace');
  if (allowed.includes('write_file')) specs.push('- [[TOOL:write_file|đường_dẫn_file|nội_dung]] → lưu kết quả ra file trong workspace');
  if (specs.length === 0) return '';
  return `\n\nBạn có quyền dùng các công cụ sau (mỗi lượt chỉ gọi tối đa 1 lệnh, khi cần hãy chỉ in đúng dòng lệnh đó):\n${specs.join('\n')}`;
}
