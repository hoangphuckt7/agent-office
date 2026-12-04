import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { ApprovalsModal } from './components/ApprovalsModal';
import { ChibiOfficeView, type LiveToolActivity } from './components/ChibiOfficeView';
import { MarkdownView } from './components/MarkdownView';
import { NewMissionModal } from './components/NewMissionModal';
import { SettingsModal } from './components/SettingsModal';
import { TokenChartPopover } from './components/TokenChartPopover';
import { WorkspaceView } from './components/WorkspaceView';
import type { MessageDTO, OfficeState, TaskDTO, TaskStatus } from './types';

type ViewMode = 'studio' | 'missions' | 'floor' | 'flow' | 'kanban' | 'workspace';

const STATUS_META: Record<TaskStatus, { label: string; color: string }> = {
  queued: { label: 'Hàng đợi', color: 'var(--muted)' },
  in_progress: { label: 'Đang chạy', color: 'var(--accent)' },
  review: { label: 'Chờ duyệt', color: 'var(--warn)' },
  done: { label: 'Hoàn thành', color: 'var(--ok)' },
  failed: { label: 'Lỗi', color: 'var(--err)' },
};

function statusLabel(t: TaskDTO) {
  if (t.status === 'queued' && (t.resource_lane === 'gpu' || t.resource_lane === 'cpu')) {
    return `Chờ ${t.resource_lane.toUpperCase()}`;
  }
  return STATUS_META[t.status].label;
}

export default function App() {
  const [state, setState] = useState<OfficeState | null>(null);
  const [view, setView] = useState<ViewMode>('studio');
  const [missionFilter, setMissionFilter] = useState<string>('all');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageDTO[]>([]);
  const [streamBuf, setStreamBuf] = useState<Record<string, string>>({});
  const [liveTools, setLiveTools] = useState<Record<string, LiveToolActivity>>({});
  const [feedback, setFeedback] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [showNewMission, setShowNewMission] = useState(false);
  const [showTokenChart, setShowTokenChart] = useState(false);
  const [showApprovals, setShowApprovals] = useState(false);
  const [focusAgentId, setFocusAgentId] = useState<string | null>(null);
  const [missionStatusFilter, setMissionStatusFilter] = useState<'all' | 'active' | 'done' | 'failed'>('all');
  const [editingMissionId, setEditingMissionId] = useState<string | null>(null);
  const [editMissionTitle, setEditMissionTitle] = useState('');
  const [editMissionDesc, setEditMissionDesc] = useState('');
  const [editMissionStatus, setEditMissionStatus] = useState<'active' | 'done' | 'failed'>('active');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [dark, setDark] = useState(() => localStorage.getItem('ao_theme') !== 'light');

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('ao_theme', dark ? 'dark' : 'light');
  }, [dark]);

  const refresh = useCallback(async () => {
    const data = await api.getState();
    setState(data);
    setSelectedTaskId((cur) => {
      if (cur && data.tasks.some((t) => t.id === cur)) return cur;
      return data.tasks[0]?.id ?? null;
    });
  }, []);

  useEffect(() => {
    void refresh();
    const es = new EventSource('/api/events');
    es.addEventListener('state_changed', () => {
      void refresh();
    });
    es.addEventListener('task_status', () => {
      void refresh();
    });
    es.addEventListener('lanes', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data);
        if (parsed.lanes) {
          setState((prev) => (prev ? { ...prev, lanes: parsed.lanes } : prev));
        }
      } catch {
        // ignore
      }
    });
    es.addEventListener('task_chunk', (ev) => {
      try {
        const { taskId, chunk } = JSON.parse((ev as MessageEvent).data) as { taskId: string; chunk: string };
        setStreamBuf((prev) => ({ ...prev, [taskId]: (prev[taskId] ?? '') + chunk }));
      } catch {
        // ignore
      }
    });
    es.addEventListener('tool_call', (ev) => {
      try {
        const { agentId, tool, target } = JSON.parse((ev as MessageEvent).data) as {
          agentId: string;
          tool: string;
          target: string;
        };
        if (agentId && tool) {
          setLiveTools((prev) => ({ ...prev, [agentId]: { tool, target: target || '', ts: Date.now() } }));
        }
      } catch {
        // ignore
      }
    });
    return () => es.close();
  }, [refresh]);

  useEffect(() => {
    if (!selectedTaskId) {
      setMessages([]);
      return;
    }
    void api.getMessages(selectedTaskId).then(setMessages).catch(() => setMessages([]));
  }, [selectedTaskId, state?.tasks]);

  const selectedTask = useMemo(
    () => state?.tasks.find((t) => t.id === selectedTaskId) ?? null,
    [state, selectedTaskId]
  );

  if (!state) {
    return (
      <div className="h-screen flex items-center justify-center text-xs text-[var(--muted)]">
        Đang tải Văn phòng Trợ lý Agent...
      </div>
    );
  }

  const chief = state.agents.find((a) => a.is_orchestrator === 1);
  const chiefProv = state.providers.find((p) => p.id === chief?.provider_id);
  const runningCount = state.tasks.filter((t) => t.status === 'in_progress').length;
  const reviewCount = state.tasks.filter((t) => t.status === 'review').length;

  const filteredTasks =
    missionFilter === 'all' ? state.tasks : state.tasks.filter((t) => t.mission_id === missionFilter);

  const getMission = (id: string) => state.missions.find((m) => m.id === id);
  const getAgent = (id: string | null) => state.agents.find((a) => a.id === id);
  const getDept = (id: string | null) => state.departments.find((d) => d.id === id);
  const getProv = (id: string | null) => state.providers.find((p) => p.id === id);

  async function handleApprove() {
    if (!selectedTask) return;
    await api.approveTask(selectedTask.id);
    await refresh();
  }

  async function handleRevise(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTask) return;
    const text = feedback.trim() || 'Hãy chỉnh sửa lại ngắn gọn và rõ ràng hơn.';
    setFeedback('');
    setStreamBuf((prev) => ({ ...prev, [selectedTask.id]: '' }));
    await api.reviseTask(selectedTask.id, text);
    await refresh();
  }

  async function handleRetry() {
    if (!selectedTask) return;
    setStreamBuf((prev) => ({ ...prev, [selectedTask.id]: '' }));
    await api.retryTask(selectedTask.id);
    await refresh();
  }

  return (
    <div className="flex flex-col h-screen overflow-hidden">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 px-4 h-14 bg-[var(--card)] border-b border-[var(--border)] shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-md bg-[var(--fg)] text-[var(--bg)] flex items-center justify-center font-semibold text-xs shrink-0">
            AO
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-sm leading-tight truncate">
              {state.profile?.office_name || 'Văn phòng Trợ lý Agent'}
            </div>
            <div className="text-[11px] text-[var(--muted)] leading-tight truncate">
              {state.departments.length} phòng ban · {state.agents.length} nhân sự · SQLite
            </div>
          </div>
        </div>

        <nav className="flex items-center p-0.5 rounded-lg bg-[var(--bg)] border border-[var(--border)] text-xs">
          {(
            [
              ['studio', 'Văn phòng'],
              ['missions', 'Dự án'],
              ['floor', 'Phòng ban'],
              ['flow', 'Luồng dự án'],
              ['kanban', 'Bảng tổng việc'],
              ['workspace', 'Tủ hồ sơ'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setView(k)}
              className={`px-3 py-1 rounded-md font-medium cursor-pointer ${
                view === k ? 'bg-[var(--card)] text-[var(--fg)]' : 'text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => setShowApprovals(true)}
            className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-md border cursor-pointer ${
              reviewCount > 0
                ? 'bg-[var(--card)] border-[var(--warn)] text-[var(--fg)] font-semibold'
                : 'bg-[var(--bg)] border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)]'
            }`}
            title="Tổng hợp công việc cần duyệt"
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{ background: reviewCount > 0 ? 'var(--warn)' : 'var(--muted)' }}
            />
            Cần duyệt ({reviewCount})
          </button>
          <button
            onClick={() => setDark((d) => !d)}
            className="text-xs px-2.5 py-1.5 rounded-md bg-[var(--bg)] border border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
            title="Chuyển chế độ Sáng / Tối"
          >
            {dark ? 'Sáng' : 'Tối'}
          </button>
          <button
            onClick={() => setShowSettings(true)}
            className="text-xs px-3 py-1.5 rounded-md bg-[var(--bg)] border border-[var(--border)] text-[var(--fg)] hover:border-[var(--border-hover)] cursor-pointer"
          >
            Cấu hình
          </button>
          <button
            onClick={() => setShowNewMission(true)}
            className="text-xs px-3 py-1.5 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 cursor-pointer"
          >
            + Dự án mới
          </button>
        </div>
      </header>

      {/* Sub-bar: Missions Strip (hidden in full-office Studio view) + Resource Lanes */}
      <div className="px-4 py-2 bg-[var(--bg)] border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2 shrink-0">
        {view === 'studio' ? (
          <div className="flex items-center gap-2 text-xs text-[var(--muted)]">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--ok)]" />
            <span>
              Toàn văn phòng · <strong className="text-[var(--fg)]">{runningCount}</strong> việc đang chạy ·{' '}
              <strong className="text-[var(--fg)]">{state.missions.filter((m) => m.status === 'active').length}</strong>{' '}
              dự án hoạt động
            </span>
          </div>
        ) : (
        <div className="flex items-center gap-1.5 overflow-x-auto min-w-0">
          <span className="text-xs text-[var(--muted)] mr-1 shrink-0">Dự án:</span>
          <button
            onClick={() => setMissionFilter('all')}
            className={`text-xs px-2.5 py-1 rounded-md border cursor-pointer shrink-0 ${
              missionFilter === 'all'
                ? 'bg-[var(--card)] border-[var(--accent)] text-[var(--fg)] font-medium'
                : 'border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)]'
            }`}
          >
            Tất cả ({state.missions.length})
          </button>
          {state.missions.map((m) => {
            const mTasks = state.tasks.filter((t) => t.mission_id === m.id);
            const done = mTasks.filter((t) => t.status === 'done').length;
            const active = missionFilter === m.id;
            return (
              <button
                key={m.id}
                onClick={() => setMissionFilter(m.id)}
                className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md border cursor-pointer shrink-0 ${
                  active
                    ? 'bg-[var(--card)] border-[var(--accent)] text-[var(--fg)] font-medium'
                    : 'border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: m.color }} />
                <span className="font-mono">{m.code}</span>
                <span className="hidden md:inline max-w-[160px] truncate">{m.title}</span>
                <span className="font-mono text-[11px] opacity-70">
                  {done}/{mTasks.length}
                </span>
              </button>
            );
          })}
        </div>
        )}

        {/* Resource Lanes + Token Chart Pill (accessible from all tabs) */}
        <div className="flex items-center gap-3 text-xs font-mono text-[var(--muted)] shrink-0 pl-3 border-l border-[var(--border)]">
          <span>
            API <strong className="text-[var(--fg)]">{state.lanes.api.active}/{state.lanes.api.limit}</strong>
          </span>
          <span>
            CPU{' '}
            <strong className={state.lanes.cpu.active >= state.lanes.cpu.limit ? 'text-[var(--warn)]' : 'text-[var(--fg)]'}>
              {state.lanes.cpu.active}/{state.lanes.cpu.limit}
            </strong>
          </span>
          <span>
            GPU{' '}
            <strong className={state.lanes.gpu.active >= state.lanes.gpu.limit ? 'text-[var(--warn)]' : 'text-[var(--fg)]'}>
              {state.lanes.gpu.active}/{state.lanes.gpu.limit}
            </strong>
          </span>
          {state.token_stats && (
            <button
              onClick={() => setShowTokenChart((o) => !o)}
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border cursor-pointer transition ${
                showTokenChart
                  ? 'bg-[var(--card)] border-[var(--accent)] text-[var(--fg)]'
                  : 'bg-[var(--card)] border-[var(--border)] text-[var(--fg)] hover:border-[var(--border-hover)]'
              }`}
              title="Xem biểu đồ tiêu thụ token hôm nay"
            >
              <span
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{
                  background:
                    state.token_stats.exceeded_count > 0
                      ? 'var(--err)'
                      : state.token_stats.warn_count > 0
                        ? 'var(--warn)'
                        : 'var(--ok)',
                }}
              />
              <span>
                Token{' '}
                <strong>
                  {state.token_stats.total_today >= 1000
                    ? `${(state.token_stats.total_today / 1000).toFixed(1)}k`
                    : state.token_stats.total_today}
                </strong>
              </span>
              <span className="text-[10px] text-[var(--muted)]">▾</span>
            </button>
          )}
        </div>
      </div>

      {showTokenChart && state.token_stats && (
        <TokenChartPopover
          initialStats={state.token_stats}
          providers={state.providers}
          onClose={() => setShowTokenChart(false)}
        />
      )}

      {/* Main Split */}
      {view === 'studio' ? (
        <ChibiOfficeView
          state={state}
          dark={dark}
          streamBuf={streamBuf}
          liveTools={liveTools}
          focusAgentId={focusAgentId}
          onClearFocusAgent={() => setFocusAgentId(null)}
          onRefresh={refresh}
          onOpenApprovals={() => setShowApprovals(true)}
          onOpenTaskDetail={(taskId) => {
            setSelectedTaskId(taskId);
            setView('floor');
          }}
        />
      ) : view === 'workspace' ? (
        <WorkspaceView />
      ) : (
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <main className="flex-1 flex flex-col min-w-0 overflow-hidden bg-[var(--bg)]">
          {/* VIEW 0: MISSIONS MANAGEMENT */}
          {view === 'missions' && (
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1.5 text-xs">
                  {(
                    [
                      ['all', `Tất cả (${state.missions.length})`],
                      ['active', `Đang chạy (${state.missions.filter((m) => m.status === 'active').length})`],
                      ['done', `Hoàn thành (${state.missions.filter((m) => m.status === 'done').length})`],
                      ['failed', `Lỗi (${state.missions.filter((m) => m.status === 'failed').length})`],
                    ] as const
                  ).map(([st, label]) => (
                    <button
                      key={st}
                      onClick={() => setMissionStatusFilter(st)}
                      className={`px-2.5 py-1 rounded-md border cursor-pointer ${
                        missionStatusFilter === st
                          ? 'bg-[var(--card)] border-[var(--accent)] text-[var(--fg)] font-medium'
                          : 'border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => setShowNewMission(true)}
                  className="text-xs px-3 py-1.5 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 cursor-pointer"
                >
                  + Tạo dự án mới
                </button>
              </div>

              {(() => {
                const list =
                  missionStatusFilter === 'all'
                    ? state.missions
                    : state.missions.filter((m) => m.status === missionStatusFilter);
                if (list.length === 0) {
                  return (
                    <div className="rounded-lg bg-[var(--card)] border border-[var(--border)] p-10 text-center text-xs text-[var(--muted)] space-y-3">
                      <div>Chưa có dự án nào trong danh mục này.</div>
                      <button
                        onClick={() => setShowNewMission(true)}
                        className="px-3 py-1.5 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] font-medium cursor-pointer"
                      >
                        + Giao dự án đầu tiên
                      </button>
                    </div>
                  );
                }

                return (
                  <div className="space-y-2.5">
                    {list.map((m) => {
                      const mTasks = state.tasks.filter((t) => t.mission_id === m.id);
                      const doneCount = mTasks.filter((t) => t.status === 'done').length;
                      const pct = mTasks.length > 0 ? Math.round((doneCount / mTasks.length) * 100) : 0;
                      const deptNames = [
                        ...new Set(
                          mTasks
                            .map((t) => getDept(t.department_id)?.name)
                            .filter((x): x is string => Boolean(x))
                        ),
                      ];
                      const isEditing = editingMissionId === m.id;
                      const mStatusColor =
                        m.status === 'done' ? 'var(--ok)' : m.status === 'failed' ? 'var(--err)' : 'var(--accent)';
                      const mStatusLabel =
                        m.status === 'done' ? 'Hoàn thành' : m.status === 'failed' ? 'Có lỗi' : 'Đang chạy';

                      return (
                        <div
                          key={m.id}
                          className="rounded-lg bg-[var(--card)] border border-[var(--border)] p-4 space-y-3"
                        >
                          {isEditing ? (
                            <form
                              onSubmit={async (e) => {
                                e.preventDefault();
                                await api.updateMission(m.id, {
                                  title: editMissionTitle,
                                  description: editMissionDesc,
                                  status: editMissionStatus,
                                });
                                setEditingMissionId(null);
                                await refresh();
                              }}
                              className="space-y-2.5 text-xs"
                            >
                              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                <input
                                  required
                                  value={editMissionTitle}
                                  onChange={(e) => setEditMissionTitle(e.target.value)}
                                  className="sm:col-span-2 px-3 py-1.5 rounded-md bg-[var(--bg)] border border-[var(--border)] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                                />
                                <select
                                  value={editMissionStatus}
                                  onChange={(e) => setEditMissionStatus(e.target.value as 'active' | 'done' | 'failed')}
                                  className="px-2.5 py-1.5 rounded-md bg-[var(--bg)] border border-[var(--border)] text-[var(--fg)]"
                                >
                                  <option value="active">Đang chạy</option>
                                  <option value="done">Hoàn thành</option>
                                  <option value="failed">Lỗi</option>
                                </select>
                              </div>
                              <textarea
                                rows={2}
                                value={editMissionDesc}
                                onChange={(e) => setEditMissionDesc(e.target.value)}
                                placeholder="Mô tả dự án..."
                                className="w-full px-3 py-1.5 rounded-md bg-[var(--bg)] border border-[var(--border)] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                              />
                              <div className="flex justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={() => setEditingMissionId(null)}
                                  className="px-3 py-1 rounded border border-[var(--border)] text-[var(--muted)] cursor-pointer"
                                >
                                  Hủy
                                </button>
                                <button
                                  type="submit"
                                  className="px-3 py-1 rounded bg-[var(--accent)] text-[var(--accent-fg)] font-medium cursor-pointer"
                                >
                                  Lưu
                                </button>
                              </div>
                            </form>
                          ) : (
                            <>
                              <div className="flex flex-wrap items-start justify-between gap-3">
                                <div className="min-w-0 space-y-1">
                                  <div className="flex items-center gap-2 text-xs">
                                    <span className="inline-flex items-center gap-1.5 font-mono text-[var(--muted)]">
                                      <span className="w-2 h-2 rounded-full" style={{ background: m.color }} />
                                      {m.code}
                                    </span>
                                    <span className="inline-flex items-center gap-1 font-medium" style={{ color: mStatusColor }}>
                                      <span className="w-1.5 h-1.5 rounded-full" style={{ background: mStatusColor }} />
                                      {mStatusLabel}
                                    </span>
                                    <span className="text-[11px] text-[var(--muted)]">
                                      · {new Date(m.created_at).toLocaleString('vi-VN')}
                                    </span>
                                  </div>
                                  <div className="text-sm font-semibold">{m.title}</div>
                                  {m.description && (
                                    <div className="text-xs text-[var(--muted)] line-clamp-2">{m.description}</div>
                                  )}
                                </div>

                                <div className="flex items-center gap-1.5 text-xs shrink-0">
                                  <button
                                    onClick={() => {
                                      setMissionFilter(m.id);
                                      if (mTasks[0]) setSelectedTaskId(mTasks[0].id);
                                      setView('flow');
                                    }}
                                    className="px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[var(--fg)] hover:border-[var(--accent)] cursor-pointer"
                                  >
                                    Xem luồng
                                  </button>
                                  <a
                                    href={`/api/missions/${m.id}/export`}
                                    download={`${m.code}.md`}
                                    className="px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)] no-underline"
                                  >
                                    Xuất .md
                                  </a>
                                  <button
                                    onClick={() => {
                                      setEditingMissionId(m.id);
                                      setEditMissionTitle(m.title);
                                      setEditMissionDesc(m.description);
                                      setEditMissionStatus(m.status);
                                    }}
                                    className="px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
                                  >
                                    Sửa
                                  </button>
                                  {confirmDeleteId === m.id ? (
                                    <button
                                      onClick={async () => {
                                        await api.deleteMission(m.id);
                                        setConfirmDeleteId(null);
                                        if (missionFilter === m.id) setMissionFilter('all');
                                        await refresh();
                                      }}
                                      className="px-2.5 py-1 rounded-md bg-[var(--err)] text-white font-medium cursor-pointer"
                                    >
                                      Xác nhận xóa
                                    </button>
                                  ) : (
                                    <button
                                      onClick={() => setConfirmDeleteId(m.id)}
                                      className="px-2.5 py-1 rounded-md border border-transparent text-[var(--err)] hover:border-[var(--err)] cursor-pointer"
                                    >
                                      Xóa
                                    </button>
                                  )}
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--border)] text-xs text-[var(--muted)]">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span>Phòng ban:</span>
                                  {deptNames.length > 0 ? (
                                    deptNames.map((dn) => (
                                      <span key={dn} className="px-2 py-0.5 rounded bg-[var(--bg)] border border-[var(--border)] text-[11px]">
                                        {dn}
                                      </span>
                                    ))
                                  ) : (
                                    <span>—</span>
                                  )}
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                  <div className="w-24 h-1.5 rounded-full bg-[var(--bg)] overflow-hidden border border-[var(--border)]">
                                    <div className="h-full rounded-full" style={{ width: `${pct}%`, background: mStatusColor }} />
                                  </div>
                                  <span className="font-mono text-[11px]">
                                    {doneCount}/{mTasks.length} ({pct}%)
                                  </span>
                                </div>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          )}

          {/* VIEW 1: COMPANY FLOOR */}
          {view === 'floor' && (
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {/* Chief of Staff Bar */}
              <div className="px-4 py-3 rounded-lg bg-[var(--card)] border border-[var(--border)] flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-2 h-2 rounded-full bg-[var(--ok)] shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate">
                      {chief?.name ?? 'Điều phối trưởng'}
                      <span className="ml-2 font-mono font-normal text-[var(--muted)]">
                        {chief?.model || chiefProv?.default_model || 'Chưa gắn model'}
                      </span>
                    </div>
                    <div className="text-xs text-[var(--muted)] truncate">
                      Tự động phân bổ nhiều dự án song song · Xếp hàng theo từng vị trí & khe API/CPU/GPU
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-4 text-xs text-[var(--muted)] shrink-0">
                  <span>
                    Đang chạy: <strong className="text-[var(--fg)] font-mono">{runningCount}</strong>
                  </span>
                  <span>
                    Chờ duyệt: <strong className="text-[var(--warn)] font-mono">{reviewCount}</strong>
                  </span>
                </div>
              </div>

              {/* Departments Grid */}
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                {state.departments.map((dept) => {
                  const roles = state.agents.filter((a) => a.department_id === dept.id && !a.is_orchestrator);
                  const deptTasks = filteredTasks.filter((t) => t.department_id === dept.id);
                  const deptRunning = deptTasks.filter((t) => t.status === 'in_progress').length;
                  return (
                    <section key={dept.id} className="rounded-lg bg-[var(--card)] border border-[var(--border)] overflow-hidden">
                      <div className="px-4 py-2.5 border-b border-[var(--border)] flex items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--muted)] truncate">
                          {dept.name}
                        </h3>
                        <span className="text-xs font-mono text-[var(--muted)] shrink-0">
                          {roles.length} vị trí · {deptRunning} chạy
                        </span>
                      </div>

                      <div className="divide-y divide-[var(--border)]">
                        {roles.length === 0 ? (
                          <div className="p-4 text-xs text-[var(--muted)]">Chưa có vị trí nào. Vào Cấu hình để tuyển nhân sự.</div>
                        ) : (
                          roles.map((role) => {
                            const prov = getProv(role.provider_id);
                            const roleTasks = filteredTasks.filter((t) => t.assigned_agent_id === role.id);
                            return (
                              <div key={role.id} className="p-3 space-y-2">
                                <div className="flex items-center justify-between gap-2 text-xs">
                                  <span className="font-medium truncate">{role.name}</span>
                                  <span className="font-mono text-[11px] text-[var(--muted)] truncate">
                                    {role.model || prov?.default_model} · {role.default_lane}
                                  </span>
                                </div>
                                {roleTasks.length === 0 ? (
                                  <div className="text-xs text-[var(--muted)] opacity-60">Rảnh</div>
                                ) : (
                                  <div className="space-y-1.5">
                                    {roleTasks.map((t) => {
                                      const m = getMission(t.mission_id);
                                      const st = STATUS_META[t.status];
                                      const isSel = t.id === selectedTaskId;
                                      return (
                                        <div
                                          key={t.id}
                                          onClick={() => setSelectedTaskId(t.id)}
                                          className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-md border cursor-pointer transition ${
                                            isSel
                                              ? 'bg-[var(--bg)] border-[var(--accent)]'
                                              : 'bg-[var(--bg)] border-[var(--border)] hover:border-[var(--border-hover)]'
                                          }`}
                                        >
                                          <div className="flex items-center gap-2 min-w-0">
                                            {m && (
                                              <span className="inline-flex items-center gap-1 text-[11px] font-mono text-[var(--muted)] shrink-0">
                                                <span className="w-1.5 h-1.5 rounded-full" style={{ background: m.color }} />
                                                {m.code}
                                              </span>
                                            )}
                                            <span className="text-xs truncate">{t.title}</span>
                                          </div>
                                          <span className="inline-flex items-center gap-1.5 text-[11px] shrink-0" style={{ color: st.color }}>
                                            <span className="w-1.5 h-1.5 rounded-full" style={{ background: st.color }} />
                                            {statusLabel(t)}
                                          </span>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    </section>
                  );
                })}
              </div>
            </div>
          )}

          {/* VIEW 2: MISSION FLOW */}
          {view === 'flow' && (
            <div className="flex-1 overflow-y-auto p-4">
              {(() => {
                const targetMissionId =
                  missionFilter !== 'all'
                    ? missionFilter
                    : selectedTask?.mission_id ?? state.missions[0]?.id;
                const m = targetMissionId ? getMission(targetMissionId) : undefined;
                if (!m) {
                  return (
                    <div className="text-center text-xs text-[var(--muted)] py-12">
                      Chưa có dự án nào. Bấm "+ Dự án mới" ở góc trên phải để bắt đầu.
                    </div>
                  );
                }
                const mTasks = state.tasks.filter((t) => t.mission_id === m.id);
                const stages = [...new Set(mTasks.map((t) => t.stage))].sort((a, b) => a - b);

                return (
                  <div className="max-w-3xl mx-auto space-y-3">
                    <div className="p-4 rounded-lg bg-[var(--card)] border border-[var(--border)] flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ background: m.color }} />
                        <div className="min-w-0">
                          <div className="text-xs font-mono text-[var(--muted)]">{m.code} · Điều phối trưởng phân bổ</div>
                          <div className="text-sm font-semibold truncate">{m.title}</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <a
                          href={`/api/missions/${m.id}/export`}
                          download={`${m.code}.md`}
                          className="text-xs px-2.5 py-1 rounded border border-[var(--border)] text-[var(--fg)] hover:border-[var(--accent)] no-underline"
                        >
                          Xuất .md
                        </a>
                        <button
                          onClick={async () => {
                            await api.deleteMission(m.id);
                            setMissionFilter('all');
                            await refresh();
                          }}
                          className="text-xs px-2.5 py-1 rounded border border-[var(--border)] text-[var(--err)] hover:border-[var(--err)] cursor-pointer"
                        >
                          Xóa dự án
                        </button>
                      </div>
                    </div>

                    {stages.map((stNum) => {
                      const stTasks = mTasks.filter((t) => t.stage === stNum);
                      return (
                        <div key={stNum} className="space-y-2">
                          <div className="flex flex-col items-center">
                            <div className="w-px h-3 bg-[var(--border)]" />
                            <span className="text-[11px] px-2 py-0.5 rounded bg-[var(--card)] border border-[var(--border)] text-[var(--muted)]">
                              Đợt {stNum} · {stTasks.length > 1 ? `Song song (${stTasks.length})` : 'Nối tiếp'}
                            </span>
                            <div className="w-px h-3 bg-[var(--border)]" />
                          </div>

                          <div className={`grid grid-cols-1 ${stTasks.length > 1 ? 'md:grid-cols-2' : 'max-w-lg mx-auto w-full'} gap-3`}>
                            {stTasks.map((t) => {
                              const ag = getAgent(t.assigned_agent_id);
                              const dept = getDept(t.department_id);
                              const st = STATUS_META[t.status];
                              const isSel = t.id === selectedTaskId;
                              return (
                                <div
                                  key={t.id}
                                  onClick={() => setSelectedTaskId(t.id)}
                                  className={`p-3.5 rounded-lg bg-[var(--card)] border cursor-pointer ${
                                    isSel ? 'border-[var(--accent)]' : 'border-[var(--border)] hover:border-[var(--border-hover)]'
                                  }`}
                                >
                                  <div className="flex justify-between gap-2 mb-1 text-[11px] text-[var(--muted)]">
                                    <span className="truncate">
                                      {dept?.name ?? 'Ban Điều hành'} · {ag?.name ?? 'Chưa gán'}
                                    </span>
                                    <span className="inline-flex items-center gap-1 shrink-0" style={{ color: st.color }}>
                                      <span className="w-1.5 h-1.5 rounded-full" style={{ background: st.color }} />
                                      {statusLabel(t)}
                                    </span>
                                  </div>
                                  <div className="text-xs font-medium leading-snug">{t.title}</div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          )}

          {/* VIEW 3: MASTER KANBAN */}
          {view === 'kanban' && (
            <div className="flex-1 overflow-x-auto overflow-y-auto p-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 min-h-full items-start">
                {(['queued', 'in_progress', 'review', 'done'] as const).map((col) => {
                  const meta = STATUS_META[col];
                  const items = filteredTasks.filter((t) => t.status === col || (col === 'review' && t.status === 'failed'));
                  return (
                    <div key={col} className="rounded-lg bg-[var(--card)] border border-[var(--border)] overflow-hidden">
                      <div className="px-3 py-2.5 border-b border-[var(--border)] flex items-center justify-between text-xs">
                        <span className="inline-flex items-center gap-1.5 font-medium">
                          <span className="w-1.5 h-1.5 rounded-full" style={{ background: meta.color }} />
                          {meta.label}
                        </span>
                        <span className="font-mono text-[var(--muted)]">{items.length}</span>
                      </div>
                      <div className="p-2.5 space-y-2">
                        {items.length === 0 ? (
                          <div className="text-xs text-[var(--muted)] text-center py-6 opacity-60">Trống</div>
                        ) : (
                          items.map((t) => {
                            const m = getMission(t.mission_id);
                            const ag = getAgent(t.assigned_agent_id);
                            const isSel = t.id === selectedTaskId;
                            return (
                              <div
                                key={t.id}
                                onClick={() => setSelectedTaskId(t.id)}
                                className={`p-2.5 rounded-md bg-[var(--bg)] border cursor-pointer ${
                                  isSel ? 'border-[var(--accent)]' : 'border-[var(--border)] hover:border-[var(--border-hover)]'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2 mb-1 text-[11px] text-[var(--muted)]">
                                  <span className="inline-flex items-center gap-1 font-mono">
                                    {m && <span className="w-1.5 h-1.5 rounded-full" style={{ background: m.color }} />}
                                    {m?.code}
                                  </span>
                                  <span className="truncate">{ag?.name}</span>
                                </div>
                                <div className="text-xs leading-snug">{t.title}</div>
                                {t.status === 'failed' && <div className="text-[11px] text-[var(--err)] mt-1">Lỗi thực thi</div>}
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </main>

        {/* Right Inspector */}
        <aside className="w-full sm:w-96 bg-[var(--card)] border-l border-[var(--border)] flex flex-col shrink-0 overflow-hidden">
          {!selectedTask ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center text-xs text-[var(--muted)] space-y-3">
              <div>Chọn một đầu việc để xem chi tiết, hoặc bấm "+ Dự án mới" để giao việc cho Văn phòng.</div>
              <button
                onClick={() => setShowNewMission(true)}
                className="px-3 py-1.5 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] font-medium cursor-pointer"
              >
                + Dự án mới
              </button>
            </div>
          ) : (
            <>
              <div className="px-4 py-3.5 border-b border-[var(--border)] shrink-0 space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  {(() => {
                    const m = getMission(selectedTask.mission_id);
                    return (
                      <span className="inline-flex items-center gap-1.5 text-[var(--muted)] font-mono truncate">
                        {m && <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: m.color }} />}
                        {m?.code} · {m?.title}
                      </span>
                    );
                  })()}
                  <span
                    className="inline-flex items-center gap-1.5 font-medium shrink-0"
                    style={{ color: STATUS_META[selectedTask.status].color }}
                  >
                    <span className="w-1.5 h-1.5 rounded-full" style={{ background: STATUS_META[selectedTask.status].color }} />
                    {statusLabel(selectedTask)}
                  </span>
                </div>
                <h2 className="text-sm font-semibold leading-snug">{selectedTask.title}</h2>
                <div className="text-xs text-[var(--muted)]">
                  {getDept(selectedTask.department_id)?.name ?? 'Ban Điều hành'} →{' '}
                  {getAgent(selectedTask.assigned_agent_id)?.name ?? 'Chưa gán'} · lane:{selectedTask.resource_lane}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-3 text-xs">
                <div className="p-3 rounded-md bg-[var(--bg)] border border-[var(--border)] space-y-1">
                  <div className="text-[11px] uppercase tracking-wider text-[var(--muted)] font-medium">Lệnh được giao</div>
                  <div className="leading-relaxed whitespace-pre-wrap">{selectedTask.delegated_prompt || selectedTask.title}</div>
                </div>

                {selectedTask.error && (
                  <div className="p-3 rounded-md bg-[var(--bg)] border border-[var(--err)] text-[var(--err)] space-y-2">
                    <div className="font-medium">
                      {selectedTask.error.startsWith('BUDGET_EXCEEDED:')
                        ? 'Tạm dừng do chạm trần Token'
                        : selectedTask.error.startsWith('RATE_LIMIT:')
                          ? 'Tạm dừng do hết Quota API (429)'
                          : 'Lỗi thực thi'}
                    </div>
                    <div className="whitespace-pre-wrap">{selectedTask.error}</div>
                    <div className="flex items-center gap-2">
                      {selectedTask.error.startsWith('BUDGET_EXCEEDED:') ? (
                        <button
                          onClick={async () => {
                            setStreamBuf((prev) => ({ ...prev, [selectedTask.id]: '' }));
                            await api.overrideBudget(selectedTask.id);
                            await refresh();
                          }}
                          className="px-2.5 py-1 rounded bg-[var(--accent)] text-[var(--accent-fg)] font-medium cursor-pointer"
                        >
                          Bỏ qua hạn mức & chạy tiếp
                        </button>
                      ) : (
                        <button
                          onClick={handleRetry}
                          className="px-2.5 py-1 rounded border border-[var(--err)] text-[var(--err)] cursor-pointer"
                        >
                          Chạy lại bước này
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <div className="p-3 rounded-md bg-[var(--bg)] border border-[var(--border)] space-y-1.5">
                  <div className="text-[11px] uppercase tracking-wider text-[var(--muted)] font-medium">
                    Kết quả {selectedTask.status === 'in_progress' ? '(đang stream...)' : ''}
                  </div>
                  <MarkdownView
                    text={
                      selectedTask.status === 'in_progress'
                        ? streamBuf[selectedTask.id] || 'Agent đang xử lý...'
                        : selectedTask.result_md
                    }
                  />
                </div>

                {messages.filter((m) => m.sender_type === 'handoff' || m.sender_type === 'user' || m.content.startsWith('[Tool:')).length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] uppercase tracking-wider text-[var(--muted)] font-medium">Trao đổi, Handoff & Tool</div>
                    {messages
                      .filter((m) => m.sender_type === 'handoff' || m.sender_type === 'user' || m.content.startsWith('[Tool:'))
                      .map((m) => (
                        <div key={m.id} className="p-2.5 rounded-md bg-[var(--bg)] border border-[var(--border)] whitespace-pre-wrap">
                          <span className="font-medium text-[var(--muted)] mr-1.5">
                            [{m.sender_type === 'handoff' ? 'Handoff' : m.sender_type === 'user' ? 'Bạn' : 'Tool'}]
                          </span>
                          {m.content}
                        </div>
                      ))}
                  </div>
                )}
              </div>

              <div className="p-3 border-t border-[var(--border)] bg-[var(--bg)] space-y-2 shrink-0">
                {selectedTask.status === 'review' && (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleApprove}
                      className="flex-1 text-xs py-1.5 px-3 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 cursor-pointer"
                    >
                      Duyệt hoàn thành
                    </button>
                  </div>
                )}
                <form onSubmit={handleRevise} className="flex items-center gap-2">
                  <input
                    value={feedback}
                    onChange={(e) => setFeedback(e.target.value)}
                    placeholder="Góp ý để agent chạy lại bước này..."
                    className="flex-1 text-xs px-2.5 py-1.5 rounded-md bg-[var(--card)] border border-[var(--border)] text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="submit"
                    className="text-xs px-3 py-1.5 rounded-md border border-[var(--border)] bg-[var(--card)] text-[var(--fg)] hover:border-[var(--border-hover)] cursor-pointer"
                  >
                    Yêu cầu sửa
                  </button>
                </form>
                <button
                  onClick={() => {
                    setMissionFilter(selectedTask.mission_id);
                    setView('flow');
                  }}
                  className="w-full text-xs py-1.5 px-3 rounded-md bg-[var(--card)] border border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
                >
                  Xem sơ đồ luồng của dự án này →
                </button>
              </div>
            </>
          )}
        </aside>
      </div>
      )}

      {showSettings && (
        <SettingsModal state={state} onClose={() => setShowSettings(false)} onRefresh={() => void refresh()} />
      )}
      {showNewMission && (
        <NewMissionModal
          departments={state.departments}
          onClose={() => setShowNewMission(false)}
          onCreated={() => void refresh()}
        />
      )}
      {showApprovals && (
        <ApprovalsModal
          state={state}
          onClose={() => setShowApprovals(false)}
          onRefresh={refresh}
          onSelectAgent={(agentId) => {
            setView('studio');
            setFocusAgentId(agentId);
          }}
          onSelectTask={(taskId) => {
            setSelectedTaskId(taskId);
            setView('floor');
          }}
        />
      )}
    </div>
  );
}
