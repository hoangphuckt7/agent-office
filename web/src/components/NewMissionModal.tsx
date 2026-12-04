import { useState } from 'react';
import { api } from '../api';
import type { DepartmentDTO } from '../types';

interface Props {
  departments: DepartmentDTO[];
  onClose: () => void;
  onCreated: () => void;
}

export function NewMissionModal({ departments, onClose, onCreated }: Props) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [selectedDepts, setSelectedDepts] = useState<string[]>(departments.map((d) => d.id));
  const [requiresApproval, setRequiresApproval] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const toggleDept = (id: string) => {
    setSelectedDepts((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    setError('');
    try {
      await api.createMission({
        title: title.trim(),
        description: description.trim(),
        departmentIds: selectedDepts.length > 0 ? selectedDepts : undefined,
        requiresApprovalOnFinal: requiresApproval,
      });
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-lg rounded-lg bg-[var(--card)] border border-[var(--border)] overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between">
          <h3 className="text-sm font-semibold">Giao dự án mới cho Điều phối trưởng</h3>
          <button type="button" onClick={onClose} className="text-xs text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer">
            Đóng
          </button>
        </div>

        <div className="p-4 space-y-3.5 text-xs">
          <div>
            <label className="block text-[var(--muted)] mb-1">Mục tiêu / Tên dự án</label>
            <input
              required
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="VD: Nghiên cứu 5 chủ đề video ngắn về AI tuần này và viết kịch bản 60s"
              className="w-full px-3 py-2 rounded-md bg-[var(--bg)] border border-[var(--border)] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div>
            <label className="block text-[var(--muted)] mb-1">Yêu cầu chi tiết (tùy chọn)</label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Giọng văn, độ dài, định dạng đầu ra hoặc lưu ý riêng..."
              className="w-full px-3 py-2 rounded-md bg-[var(--bg)] border border-[var(--border)] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div>
            <label className="block text-[var(--muted)] mb-1.5">Phòng ban tham gia</label>
            <div className="grid grid-cols-2 gap-2">
              {departments.map((d) => (
                <label
                  key={d.id}
                  className="flex items-center gap-2 px-2.5 py-2 rounded-md bg-[var(--bg)] border border-[var(--border)] cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={selectedDepts.includes(d.id)}
                    onChange={() => toggleDept(d.id)}
                    className="accent-[var(--accent)]"
                  />
                  <span className="truncate">{d.name}</span>
                </label>
              ))}
            </div>
          </div>

          <label className="flex items-center gap-2 text-[var(--muted)] cursor-pointer">
            <input
              type="checkbox"
              checked={requiresApproval}
              onChange={(e) => setRequiresApproval(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span>Dừng ở cột "Chờ duyệt" tại bước cuối để tôi kiểm tra trước khi hoàn thành</span>
          </label>

          {error && <div className="text-[var(--err)]">{error}</div>}
        </div>

        <div className="px-4 py-2.5 border-t border-[var(--border)] bg-[var(--bg)] flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="text-xs px-3 py-1.5 rounded-md border border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
          >
            Hủy
          </button>
          <button
            type="submit"
            disabled={busy}
            className="text-xs px-4 py-1.5 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            {busy ? 'Đang điều phối...' : 'Phân bổ vào phòng ban'}
          </button>
        </div>
      </form>
    </div>
  );
}
