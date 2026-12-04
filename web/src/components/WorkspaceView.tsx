import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { WorkspaceFileDTO } from '../types';
import { MarkdownView } from './MarkdownView';

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function WorkspaceView() {
  const [files, setFiles] = useState<WorkspaceFileDTO[]>([]);
  const [groupFilter, setGroupFilter] = useState<'all' | 'projects' | 'shared'>('all');
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ path: string; content: string; size: number; truncated: boolean } | null>(null);
  const [creating, setCreating] = useState(false);
  const [newPath, setNewPath] = useState('shared/tai-lieu.md');
  const [newContent, setNewContent] = useState('');
  const [confirmDel, setConfirmDel] = useState(false);
  const [error, setError] = useState('');

  const loadFiles = useCallback(async () => {
    try {
      const res = await api.listWorkspace();
      setFiles(res.files);
      setSelectedPath((cur) => {
        if (cur && res.files.some((f) => f.path === cur)) return cur;
        return res.files[0]?.path ?? null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void loadFiles();
  }, [loadFiles]);

  useEffect(() => {
    setConfirmDel(false);
    if (!selectedPath) {
      setPreview(null);
      return;
    }
    void api
      .readWorkspaceFile(selectedPath)
      .then((data) => {
        setPreview(data);
        setError('');
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [selectedPath]);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!newPath.trim()) return;
    setError('');
    try {
      const res = await api.writeWorkspaceFile(newPath.trim(), newContent);
      setCreating(false);
      setNewContent('');
      await loadFiles();
      setSelectedPath(res.path);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDelete() {
    if (!selectedPath) return;
    try {
      await api.deleteWorkspaceFile(selectedPath);
      setConfirmDel(false);
      setSelectedPath(null);
      await loadFiles();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const visible = groupFilter === 'all' ? files : files.filter((f) => f.group === groupFilter);

  return (
    <div className="flex-1 min-h-0 flex overflow-hidden">
      {/* Left File List */}
      <div className="w-72 sm:w-80 border-r border-[var(--border)] bg-[var(--card)] flex flex-col shrink-0 min-h-0">
        <div className="p-3 border-b border-[var(--border)] space-y-2 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold">Tủ hồ sơ (workspace/)</span>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => void loadFiles()}
                className="text-[11px] px-2 py-1 rounded border border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
              >
                Làm mới
              </button>
              <button
                onClick={() => {
                  setCreating(true);
                  setError('');
                }}
                className="text-[11px] px-2 py-1 rounded bg-[var(--accent)] text-[var(--accent-fg)] font-medium cursor-pointer"
              >
                + Tạo file
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1 text-[11px]">
            {(
              [
                ['all', `Tất cả (${files.length})`],
                ['projects', `Theo dự án (${files.filter((f) => f.group === 'projects').length})`],
                ['shared', `Dùng chung (${files.filter((f) => f.group === 'shared').length})`],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setGroupFilter(k)}
                className={`px-2 py-1 rounded border cursor-pointer ${
                  groupFilter === k
                    ? 'bg-[var(--bg)] border-[var(--accent)] text-[var(--fg)] font-medium'
                    : 'border-transparent text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {visible.length === 0 ? (
            <div className="p-4 text-center text-xs text-[var(--muted)] space-y-1">
              <div>Chưa có file nào.</div>
              <div className="text-[11px] opacity-75">
                File do nhân viên xuất sẽ nằm ở <code className="font-mono">projects/DA-XX/</code>, tài liệu nền ở{' '}
                <code className="font-mono">shared/</code>.
              </div>
            </div>
          ) : (
            visible.map((f) => {
              const sel = !creating && selectedPath === f.path;
              return (
                <button
                  key={f.path}
                  onClick={() => {
                    setCreating(false);
                    setSelectedPath(f.path);
                  }}
                  className={`w-full text-left px-2.5 py-2 rounded-md border transition cursor-pointer ${
                    sel
                      ? 'bg-[var(--bg)] border-[var(--accent)]'
                      : 'border-transparent hover:bg-[var(--bg)]/60'
                  }`}
                >
                  <div className="text-xs font-mono truncate">{f.path}</div>
                  <div className="flex items-center justify-between text-[11px] text-[var(--muted)] mt-0.5">
                    <span>{f.group === 'projects' ? 'Dự án' : f.group === 'shared' ? 'Dùng chung' : 'Khác'}</span>
                    <span className="font-mono">{formatBytes(f.size)}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right Preview / Create Panel */}
      <div className="flex-1 min-w-0 flex flex-col bg-[var(--bg)] overflow-hidden">
        {error && (
          <div className="px-4 py-2 text-xs text-[var(--err)] border-b border-[var(--border)] bg-[var(--card)]">
            {error}
          </div>
        )}

        {creating ? (
          <form onSubmit={handleCreate} className="flex-1 min-h-0 flex flex-col p-4 gap-3">
            <div className="flex items-center justify-between shrink-0">
              <h3 className="text-sm font-semibold">Tạo file tài liệu mới trong Tủ hồ sơ</h3>
              <button
                type="button"
                onClick={() => setCreating(false)}
                className="text-xs text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
              >
                Hủy
              </button>
            </div>
            <div className="shrink-0">
              <label className="block text-xs text-[var(--muted)] mb-1">
                Đường dẫn (VD: <code className="font-mono">shared/mau-kich-ban.md</code> hoặc{' '}
                <code className="font-mono">projects/DA-01/brief.md</code>)
              </label>
              <input
                required
                value={newPath}
                onChange={(e) => setNewPath(e.target.value)}
                className="w-full px-3 py-2 rounded-md bg-[var(--card)] border border-[var(--border)] text-[var(--fg)] font-mono text-xs focus:outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div className="flex-1 min-h-0 flex flex-col">
              <label className="block text-xs text-[var(--muted)] mb-1 shrink-0">Nội dung file</label>
              <textarea
                value={newContent}
                onChange={(e) => setNewContent(e.target.value)}
                placeholder="Dán tài liệu đầu vào, mẫu kịch bản hoặc dữ liệu để nhân viên đọc..."
                className="flex-1 min-h-0 w-full px-3 py-2 rounded-md bg-[var(--card)] border border-[var(--border)] text-[var(--fg)] font-mono text-xs leading-relaxed resize-none focus:outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div className="flex justify-end shrink-0">
              <button
                type="submit"
                className="text-xs px-4 py-1.5 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] font-medium cursor-pointer"
              >
                Lưu file vào Tủ hồ sơ
              </button>
            </div>
          </form>
        ) : !preview ? (
          <div className="flex-1 flex items-center justify-center text-xs text-[var(--muted)] p-6 text-center">
            Chọn một file ở cột trái để xem nội dung, hoặc bấm "+ Tạo file" để thêm tài liệu vào ngăn shared/ cho các phòng ban dùng chung.
          </div>
        ) : (
          <>
            <div className="px-4 py-3 border-b border-[var(--border)] bg-[var(--card)] flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <div className="text-xs font-mono font-semibold truncate">{preview.path}</div>
                <div className="text-[11px] text-[var(--muted)]">
                  {formatBytes(preview.size)}
                  {preview.truncated ? ' · (chỉ xem trước 50KB đầu, bấm Tải về để xem đủ)' : ''}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0 text-xs">
                <a
                  href={`/api/workspace/file?path=${encodeURIComponent(preview.path)}&download=1`}
                  className="px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[var(--fg)] hover:border-[var(--accent)] no-underline"
                >
                  Tải về
                </a>
                {confirmDel ? (
                  <button
                    onClick={handleDelete}
                    className="px-2.5 py-1 rounded-md bg-[var(--err)] text-white font-medium cursor-pointer"
                  >
                    Xác nhận xóa
                  </button>
                ) : (
                  <button
                    onClick={() => setConfirmDel(true)}
                    className="px-2.5 py-1 rounded-md border border-transparent text-[var(--err)] hover:border-[var(--err)] cursor-pointer"
                  >
                    Xóa
                  </button>
                )}
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-4 text-xs">
              <div className="max-w-3xl rounded-lg bg-[var(--card)] border border-[var(--border)] p-4">
                {preview.path.toLowerCase().endsWith('.md') ? (
                  <MarkdownView text={preview.content} />
                ) : (
                  <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed m-0">{preview.content}</pre>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
