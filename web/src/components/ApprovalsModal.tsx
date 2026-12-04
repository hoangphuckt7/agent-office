import { useState } from 'react';
import { api } from '../api';
import type { OfficeState, TaskDTO } from '../types';

interface Props {
  state: OfficeState;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onSelectAgent?: (agentId: string) => void;
  onSelectTask?: (taskId: string) => void;
}

export function ApprovalsModal({ state, onClose, onRefresh, onSelectAgent, onSelectTask }: Props) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [reviseId, setReviseId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const [busyAll, setBusyAll] = useState(false);
  const [error, setError] = useState('');

  const pendingTasks = state.tasks.filter((t) => t.status === 'review');

  const getMission = (id: string) => state.missions.find((m) => m.id === id);
  const getAgent = (id: string | null) => state.agents.find((a) => a.id === id);
  const getDept = (id: string | null) => state.departments.find((d) => d.id === id);

  const isBudgetPause = (t: TaskDTO) =>
    /hạn mức|token|budget/i.test(t.error || '');

  async function handleApprove(taskId: string) {
    setBusyId(taskId);
    setError('');
    try {
      await api.approveTask(taskId);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleOverrideBudget(taskId: string) {
    setBusyId(taskId);
    setError('');
    try {
      await api.overrideBudget(taskId);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleReviseSubmit(taskId: string) {
    setBusyId(taskId);
    setError('');
    try {
      const text = feedback.trim() || 'Hãy chỉnh sửa lại ngắn gọn và rõ ràng hơn.';
      await api.reviseTask(taskId, text);
      setReviseId(null);
      setFeedback('');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleApproveAll() {
    const normalTasks = pendingTasks.filter((t) => !isBudgetPause(t));
    if (normalTasks.length === 0) return;
    setBusyAll(true);
    setError('');
    const failures: string[] = [];
    try {
      for (const t of normalTasks) {
        try {
          await api.approveTask(t.id);
        } catch (err) {
          failures.push(`${t.title}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      await onRefresh();
      if (failures.length > 0) {
        setError(`Một số việc không thể duyệt: ${failures.join(' · ')}`);
      }
    } finally {
      setBusyAll(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="approvals-modal-title"
        className="w-full max-w-2xl max-h-[84vh] rounded-xl bg-[var(--card)] border border-[var(--border)] shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Sticky Header */}
        <div className="px-5 py-3.5 border-b border-[var(--border)] flex items-center justify-between gap-3 shrink-0">
          <div>
            <h2 id="approvals-modal-title" className="text-sm font-semibold flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--warn)]" />
              Công việc cần duyệt
              <span className="font-mono text-xs text-[var(--muted)]">({pendingTasks.length})</span>
            </h2>
            <p className="text-[11px] text-[var(--muted)] mt-0.5">
              Tổng hợp toàn bộ đầu việc chờ xác nhận từ mọi dự án · đồng bộ 2 chiều với Telegram
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-xs px-2.5 py-1 rounded-md bg-[var(--bg)] border border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
          >
            Đóng
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {error && (
            <div className="px-3 py-2 rounded-md border border-[var(--err)]/40 bg-[var(--err)]/10 text-xs text-[var(--err)]">
              {error}
            </div>
          )}
          {pendingTasks.length === 0 ? (
            <div className="py-12 text-center text-xs text-[var(--muted)]">
              Không có công việc nào đang chờ duyệt — toàn bộ văn phòng đang chạy tự động.
            </div>
          ) : (
            pendingTasks.map((t) => {
              const mission = getMission(t.mission_id);
              const agent = getAgent(t.assigned_agent_id);
              const dept = getDept(t.department_id ?? agent?.department_id ?? null);
              const budgetPaused = isBudgetPause(t);
              const preview = (budgetPaused ? t.error : t.result_md || t.delegated_prompt || '').slice(0, 320);

              return (
                <div
                  key={t.id}
                  className="p-3.5 rounded-lg bg-[var(--bg)] border border-[var(--border)] space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className="w-1.5 h-1.5 rounded-full shrink-0"
                          style={{ background: mission?.color || 'var(--warn)' }}
                        />
                        {mission && (
                          <span className="font-mono text-xs font-semibold text-[var(--accent)]">
                            {mission.code}
                          </span>
                        )}
                        <span className="text-xs font-semibold text-[var(--fg)]">{t.title}</span>
                      </div>
                      <div className="text-[11px] text-[var(--muted)] mt-0.5">
                        {agent?.name || 'Chưa phân công'}
                        {dept ? ` · ${dept.name}` : ''}
                        {' · '}
                        <span className="text-[var(--warn)] font-medium">
                          {budgetPaused ? 'Tạm dừng do hạn mức token ngày' : 'Chờ duyệt kết quả'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {preview && (
                    <div className="p-2.5 rounded-md bg-[var(--card)] border border-[var(--border)] text-xs text-[var(--muted)] leading-relaxed whitespace-pre-wrap">
                      {preview}
                      {(t.result_md?.length ?? 0) > 320 ? '…' : ''}
                    </div>
                  )}

                  {reviseId === t.id && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleReviseSubmit(t.id);
                      }}
                      className="flex items-center gap-2 pt-1"
                    >
                      <input
                        value={feedback}
                        onChange={(e) => setFeedback(e.target.value)}
                        placeholder="Nhập yêu cầu chỉnh sửa cho nhân sự..."
                        className="flex-1 text-xs px-2.5 py-1.5 rounded-md bg-[var(--card)] border border-[var(--border)] text-[var(--fg)] outline-none focus:border-[var(--accent)]"
                        autoFocus
                      />
                      <button
                        type="submit"
                        disabled={busyId === t.id}
                        className="text-xs px-3 py-1.5 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] font-medium cursor-pointer disabled:opacity-50"
                      >
                        Gửi lại
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setReviseId(null);
                          setFeedback('');
                        }}
                        className="text-xs px-2 py-1.5 rounded-md border border-[var(--border)] text-[var(--muted)] cursor-pointer"
                      >
                        Hủy
                      </button>
                    </form>
                  )}

                  <div className="flex items-center justify-between gap-2 pt-0.5 flex-wrap">
                    <div className="flex items-center gap-1.5">
                      {agent && onSelectAgent && (
                        <button
                          onClick={() => {
                            onSelectAgent(agent.id);
                            onClose();
                          }}
                          className="text-[11px] px-2.5 py-1 rounded-md bg-[var(--card)] border border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
                        >
                          Xem nhân sự
                        </button>
                      )}
                      {onSelectTask && (
                        <button
                          onClick={() => {
                            onSelectTask(t.id);
                            onClose();
                          }}
                          className="text-[11px] px-2.5 py-1 rounded-md bg-[var(--card)] border border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
                        >
                          Mở hồ sơ việc
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {budgetPaused ? (
                        <button
                          disabled={busyId === t.id}
                          onClick={() => void handleOverrideBudget(t.id)}
                          className="text-xs px-3 py-1 rounded-md bg-[var(--warn)] text-white font-medium hover:opacity-90 cursor-pointer disabled:opacity-50"
                        >
                          Bỏ qua hạn mức &amp; chạy tiếp
                        </button>
                      ) : (
                        <>
                          <button
                            disabled={busyId === t.id}
                            onClick={() => {
                              setReviseId(reviseId === t.id ? null : t.id);
                              setFeedback('');
                            }}
                            className="text-xs px-2.5 py-1 rounded-md bg-[var(--card)] border border-[var(--border)] text-[var(--fg)] hover:border-[var(--border-hover)] cursor-pointer"
                          >
                            Yêu cầu làm lại
                          </button>
                          <button
                            disabled={busyId === t.id}
                            onClick={() => void handleApprove(t.id)}
                            className="text-xs px-3 py-1 rounded-md bg-[var(--ok)] text-white font-medium hover:opacity-90 cursor-pointer disabled:opacity-50"
                          >
                            {busyId === t.id ? 'Đang duyệt...' : 'Duyệt'}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Sticky Footer */}
        <div className="px-5 py-3 border-t border-[var(--border)] bg-[var(--bg)] flex items-center justify-between gap-3 shrink-0">
          <span className="text-[11px] text-[var(--muted)]">
            Có thể duyệt nhanh trên điện thoại bằng lệnh <span className="font-mono">/pending</span>
          </span>
          {pendingTasks.some((t) => !isBudgetPause(t)) && (
            <button
              disabled={busyAll}
              onClick={() => void handleApproveAll()}
              className="text-xs px-3.5 py-1.5 rounded-md bg-[var(--ok)] text-white font-medium hover:opacity-90 cursor-pointer disabled:opacity-50"
            >
              {busyAll ? 'Đang duyệt...' : 'Duyệt tất cả'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
