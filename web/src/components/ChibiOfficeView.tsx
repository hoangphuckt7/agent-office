import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { AgentDTO, OfficeState, TaskDTO } from '../types';

export interface LiveToolActivity {
  tool: string;
  target: string;
  ts: number;
}

interface Props {
  state: OfficeState;
  dark: boolean;
  streamBuf: Record<string, string>;
  liveTools: Record<string, LiveToolActivity>;
  focusAgentId: string | null;
  onClearFocusAgent: () => void;
  onRefresh: () => Promise<void>;
  onOpenApprovals: () => void;
  onOpenTaskDetail: (taskId: string) => void;
}

const TOOL_VI_LABELS: Record<string, string> = {
  fetch_url: 'Đọc trang web',
  list_files: 'Liệt kê tệp',
  read_file: 'Đọc tài liệu',
  write_file: 'Ghi tài liệu',
};

const DEPT_PALETTE = ['#10b981', '#f59e0b', '#0ea5e9', '#e11d48', '#8b5cf6', '#14b8a6', '#ec4899'];
const SPRITE_KEYS = ['res', 'arch', 'ops', 'orch'] as const;

// 8 Computer Desks (2 rows x 4 desks) — back-view seated typing pose
const DESK_SLOTS = [
  { x: 67.0, y: 74.2, label: 'Bàn #1' },
  { x: 76.0, y: 74.2, label: 'Bàn #2' },
  { x: 85.0, y: 74.2, label: 'Bàn #3' },
  { x: 94.0, y: 74.2, label: 'Bàn #4' },
  { x: 67.0, y: 96.2, label: 'Bàn #5' },
  { x: 76.0, y: 96.2, label: 'Bàn #6' },
  { x: 85.0, y: 96.2, label: 'Bàn #7' },
  { x: 94.0, y: 96.2, label: 'Bàn #8' },
];

// Waypoint Graphs for Autonomous Hallway Roaming (no wall clipping!)
type WayNode = { x: number; y: number; label: string; n: string[] };

const GRAPH: Record<'office' | 'plaza', { nodes: Record<string, WayNode>; roamSpots: string[] }> = {
  office: {
    nodes: {
      hall_c:   { x: 56,   y: 47,   label: 'Hành lang chính',  n: ['hall_l', 'hall_d', 'sofa_t', 'book'] },
      hall_l:   { x: 30,   y: 46,   label: 'Lối sang Café',    n: ['hall_c', 'cafe_bar', 'cafe_t1', 'cafe_t2', 'book'] },
      hall_d:   { x: 58,   y: 78,   label: 'Lối khu bàn việc', n: ['hall_c', 'sofa_s'] },
      cafe_bar: { x: 15.8, y: 40,   label: 'Quầy Espresso',    n: ['hall_l', 'cafe_t1'] },
      cafe_t1:  { x: 17.5, y: 53,   label: 'Bàn Café #1',      n: ['hall_l', 'cafe_bar', 'cafe_t2'] },
      cafe_t2:  { x: 24.5, y: 68,   label: 'Bàn Café cửa sổ',  n: ['hall_l', 'cafe_t1'] },
      book:     { x: 43,   y: 35,   label: 'Kệ sách thư viện', n: ['hall_c', 'hall_l'] },
      sofa_t:   { x: 44,   y: 62.0, label: 'Ghế Sofa kem',     n: ['hall_c', 'sofa_s'] },
      sofa_s:   { x: 52.0, y: 76.0, label: 'Ghế Sofa xanh',    n: ['sofa_t', 'hall_d'] },
    },
    roamSpots: ['sofa_t', 'cafe_bar', 'book', 'cafe_t1', 'sofa_s', 'cafe_t2'],
  },
  plaza: {
    nodes: {
      p_w:    { x: 37, y: 50, label: 'Đài phun nước (Tây)',  n: ['p_n', 'p_s', 'bench', 'cafe_l'] },
      p_n:    { x: 50, y: 32, label: 'Lối bắc Quảng trường', n: ['p_w', 'p_e', 'cafe_t'] },
      p_e:    { x: 63, y: 50, label: 'Đài phun nước (Đông)', n: ['p_n', 'p_s', 'bridge'] },
      p_s:    { x: 50, y: 67, label: 'Lối nam Quảng trường', n: ['p_w', 'p_e'] },
      bench:  { x: 24, y: 41, label: 'Ghế gỗ hoa anh đào',   n: ['p_w', 'cafe_t'] },
      cafe_t: { x: 38, y: 16, label: 'Sân Café phía trên',   n: ['p_n', 'bench'] },
      cafe_l: { x: 16, y: 67, label: 'Sân Café phía trái',   n: ['p_w'] },
      bridge: { x: 76, y: 49, label: 'Cầu gỗ qua hồ sen',    n: ['p_e', 'gazebo'] },
      gazebo: { x: 86, y: 26, label: 'Chòi gỗ nghỉ mát',     n: ['bridge'] },
    },
    roamSpots: ['p_w', 'p_e', 'bench', 'cafe_t', 'cafe_l', 'bridge', 'gazebo', 'p_n', 'p_s'],
  },
};

function nearestNode(zone: 'office' | 'plaza', x: number, y: number): string {
  const nodes = GRAPH[zone].nodes;
  let best = Object.keys(nodes)[0];
  let bestD = 1e9;
  for (const [k, v] of Object.entries(nodes)) {
    const d = Math.hypot(v.x - x, v.y - y);
    if (d < bestD) {
      bestD = d;
      best = k;
    }
  }
  return best;
}

function bfsPath(zone: 'office' | 'plaza', fromKey: string, toKey: string): string[] {
  if (fromKey === toKey) return [toKey];
  const nodes = GRAPH[zone].nodes;
  const q: string[][] = [[fromKey]];
  const seen = new Set([fromKey]);
  while (q.length) {
    const path = q.shift()!;
    const cur = path[path.length - 1];
    for (const nxt of nodes[cur]?.n ?? []) {
      if (seen.has(nxt)) continue;
      const nextPath = [...path, nxt];
      if (nxt === toKey) return nextPath;
      seen.add(nxt);
      q.push(nextPath);
    }
  }
  return [toKey];
}

function hashIdx(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return Math.abs(h);
}

interface PlacedActor {
  agent: AgentDTO;
  zone: 'office' | 'plaza';
  x: number;
  y: number;
  pose: 'front' | 'back';
  seatLabel: string;
  sprite: string;
  hue: number;
  deptColor: string;
  deptName: string;
  activeTask: TaskDTO | null;
  reviewTask: TaskDTO | null;
  queuedTasks: TaskDTO[];
  isWorking: boolean;
}

export function ChibiOfficeView({
  state,
  dark,
  streamBuf,
  liveTools,
  focusAgentId,
  onClearFocusAgent,
  onRefresh,
  onOpenApprovals,
  onOpenTaskDetail,
}: Props) {
  const [zone, setZone] = useState<'office' | 'plaza'>('office');
  const [deptFilter, setDeptFilter] = useState<string>('all');
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [autoRoam, setAutoRoam] = useState(true);
  const [roamPositions, setRoamPositions] = useState<
    Record<string, { x: number; y: number; seatLabel: string; walking: boolean; faceLeft: boolean }>
  >({});
  const [busyAction, setBusyAction] = useState(false);

  // Zoom & Pan (clamped >= 100%, zero black margins!)
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [camPreset, setCamPreset] = useState<'all' | 'desks' | 'meeting' | 'cafe'>('all');
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startY: number }>({ startX: 0, startY: 0 });
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const walkTimersRef = useRef<Record<string, number>>({});
  const roamPosRef = useRef(roamPositions);
  roamPosRef.current = roamPositions;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  // Map department -> color
  const deptColorMap = useMemo(() => {
    const map: Record<string, string> = {};
    state.departments.forEach((d, idx) => {
      map[d.id] = DEPT_PALETTE[idx % DEPT_PALETTE.length];
    });
    return map;
  }, [state.departments]);

  // Dynamically seat ALL agents (handles 6, 10, 20+ agents cleanly!)
  const placedActors = useMemo<PlacedActor[]>(() => {
    const tasksByAgent = new Map<string, TaskDTO[]>();
    for (const t of state.tasks) {
      if (!t.assigned_agent_id) continue;
      const arr = tasksByAgent.get(t.assigned_agent_id) ?? [];
      arr.push(t);
      tasksByAgent.set(t.assigned_agent_id, arr);
    }

    // Sort agents by orchestrator first, then department_id for soft department clustering
    const sorted = [...state.agents].sort((a, b) => {
      if (a.is_orchestrator !== b.is_orchestrator) return b.is_orchestrator - a.is_orchestrator;
      return (a.department_id || '').localeCompare(b.department_id || '');
    });

    let deskCursor = 0;
    let officeIdleCursor = 0;
    let plazaCursor = 0;

    return sorted.map((agent, idx) => {
      const myTasks = tasksByAgent.get(agent.id) ?? [];
      const activeTask = myTasks.find((t) => t.status === 'in_progress') ?? null;
      const reviewTask = myTasks.find((t) => t.status === 'review') ?? null;
      const queuedTasks = myTasks.filter((t) => t.status === 'queued');
      const isWorking = Boolean(activeTask) || agent.status === 'working';

      const dept = state.departments.find((d) => d.id === agent.department_id);
      const deptColor = agent.is_orchestrator
        ? '#7c3aed'
        : (agent.department_id && deptColorMap[agent.department_id]) || '#64748b';
      const deptName = agent.is_orchestrator ? 'Điều phối chung' : dept?.name || 'Chưa phân phòng';

      // Deterministic Chibi sprite + subtle hue shift for extra agents (>4)
      let sprite = 'orch';
      let hue = 0;
      if (agent.is_orchestrator) {
        sprite = 'orch';
      } else {
        const h = hashIdx(agent.id);
        sprite = SPRITE_KEYS[h % SPRITE_KEYS.length];
        if (idx >= 4) hue = ((idx - 3) * 55) % 300;
      }

      let aZone: 'office' | 'plaza' = 'office';
      let x = 56;
      let y = 47;
      let pose: 'front' | 'back' = 'front';
      let seatLabel = 'Hành lang chính';

      if (agent.is_orchestrator) {
        aZone = 'office';
        x = 80.5;
        y = 22.0;
        pose = 'front';
        seatLabel = 'Phòng họp Shoji';
      } else if (isWorking && deskCursor < DESK_SLOTS.length) {
        const slot = DESK_SLOTS[deskCursor++];
        aZone = 'office';
        x = slot.x;
        y = slot.y;
        pose = 'back';
        seatLabel = `${slot.label} · Văn phòng`;
      } else if (officeIdleCursor < 4) {
        const spotKey = GRAPH.office.roamSpots[officeIdleCursor % GRAPH.office.roamSpots.length];
        const spot = GRAPH.office.nodes[spotKey];
        officeIdleCursor++;
        aZone = 'office';
        x = spot.x;
        y = spot.y;
        pose = 'front';
        seatLabel = spot.label;
      } else {
        const spotKey = GRAPH.plaza.roamSpots[plazaCursor % GRAPH.plaza.roamSpots.length];
        const spot = GRAPH.plaza.nodes[spotKey];
        plazaCursor++;
        aZone = 'plaza';
        x = spot.x;
        y = spot.y;
        pose = 'front';
        seatLabel = `${spot.label} · Quảng trường`;
      }

      return {
        agent,
        zone: aZone,
        x,
        y,
        pose,
        seatLabel,
        sprite,
        hue,
        deptColor,
        deptName,
        activeTask,
        reviewTask,
        queuedTasks,
        isWorking,
      };
    });
  }, [state.agents, state.tasks, state.departments, deptColorMap]);

  // Handle external focus request (e.g., from ApprovalsModal "Xem nhân sự")
  useEffect(() => {
    if (!focusAgentId) return;
    const found = placedActors.find((p) => p.agent.id === focusAgentId);
    if (found) {
      setZone(found.zone);
      setSelectedAgentId(found.agent.id);
    }
    onClearFocusAgent();
  }, [focusAgentId, placedActors, onClearFocusAgent]);

  // Autonomous BFS Hallway Roaming for Idle Agents
  const walkAlongPath = useCallback(
    (agentId: string, aZone: 'office' | 'plaza', startX: number, startY: number, targetKey: string) => {
      if (walkTimersRef.current[agentId]) {
        window.clearTimeout(walkTimersRef.current[agentId]);
      }
      const startKey = nearestNode(aZone, startX, startY);
      const path = bfsPath(aZone, startKey, targetKey);
      const nodes = GRAPH[aZone].nodes;
      let curX = startX;
      let idx = 0;

      const step = () => {
        if (idx >= path.length) {
          setRoamPositions((prev) => {
            const cur = prev[agentId];
            return cur ? { ...prev, [agentId]: { ...cur, walking: false } } : prev;
          });
          return;
        }
        const pt = nodes[path[idx]];
        const faceLeft = pt.x < curX;
        curX = pt.x;
        setRoamPositions((prev) => ({
          ...prev,
          [agentId]: { x: pt.x, y: pt.y, seatLabel: pt.label, walking: true, faceLeft },
        }));
        idx++;
        walkTimersRef.current[agentId] = window.setTimeout(step, 1700);
      };
      step();
    },
    []
  );

  const placedActorsRef = useRef(placedActors);
  placedActorsRef.current = placedActors;

  useEffect(() => {
    if (!autoRoam) return;
    const timer = window.setInterval(() => {
      placedActorsRef.current.forEach((p) => {
        if (p.isWorking || p.agent.is_orchestrator) return;
        if (Math.random() > 0.4) return;
        const spots = GRAPH[p.zone].roamSpots;
        const pick = spots[Math.floor(Math.random() * spots.length)];
        const cur = roamPosRef.current[p.agent.id];
        walkAlongPath(p.agent.id, p.zone, cur?.x ?? p.x, cur?.y ?? p.y, pick);
      });
    }, 5400);
    return () => window.clearInterval(timer);
  }, [autoRoam, walkAlongPath]);

  // Clear roaming override and cancel pending walk timers when an agent starts working
  useEffect(() => {
    setRoamPositions((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const p of placedActors) {
        if (p.isWorking) {
          if (walkTimersRef.current[p.agent.id]) {
            window.clearTimeout(walkTimersRef.current[p.agent.id]);
            delete walkTimersRef.current[p.agent.id];
          }
          if (next[p.agent.id]) {
            delete next[p.agent.id];
            changed = true;
          }
        }
      }
      return changed ? next : prev;
    });
  }, [placedActors]);

  // Clean up walk timers on unmount
  useEffect(() => {
    return () => {
      Object.values(walkTimersRef.current).forEach((t) => window.clearTimeout(t));
    };
  }, []);

  // Clamped Zoom & Pan helpers
  const clampPan = useCallback((nx: number, ny: number, z: number) => {
    const box = canvasRef.current?.getBoundingClientRect();
    if (!box || z <= 1) return { x: 0, y: 0 };
    const maxX = Math.max(0, (box.width * (z - 1)) / 2);
    const maxY = Math.max(0, (box.height * (z - 1)) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, nx)),
      y: Math.max(-maxY, Math.min(maxY, ny)),
    };
  }, []);

  const stepZoom = useCallback(
    (delta: number) => {
      const next = Math.min(2.2, Math.max(1.0, +(zoomRef.current + delta).toFixed(2)));
      setZoom(next);
      setPan((p) => clampPan(p.x, p.y, next));
    },
    [clampPan]
  );

  // Non-passive wheel zoom that ignores scrollable HUD / Inspector panels
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement | null)?.closest('[data-hud]')) return;
      e.preventDefault();
      stepZoom(e.deltaY < 0 ? 0.15 : -0.15);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [stepZoom]);

  const focusArea = useCallback(
    (area: 'all' | 'desks' | 'meeting' | 'cafe') => {
      setZone('office');
      setCamPreset(area);
      const box = canvasRef.current?.getBoundingClientRect();
      const w = box?.width ?? 1000;
      const h = box?.height ?? 600;
      if (area === 'all') {
        setZoom(1);
        setPan({ x: 0, y: 0 });
      } else if (area === 'desks') {
        setZoom(1.7);
        setPan(clampPan(-w * 0.28, -h * 0.24, 1.7));
      } else if (area === 'meeting') {
        setZoom(1.75);
        setPan(clampPan(-w * 0.28, h * 0.28, 1.75));
      } else {
        setZoom(1.65);
        setPan(clampPan(w * 0.3, h * 0.12, 1.65));
      }
    },
    [clampPan]
  );

  const officeCount = placedActors.filter((p) => p.zone === 'office').length;
  const plazaCount = placedActors.filter((p) => p.zone === 'plaza').length;
  const reviewCount = state.tasks.filter((t) => t.status === 'review').length;

  const selectedActor = placedActors.find((p) => p.agent.id === selectedAgentId) ?? null;
  const selectedMission = selectedActor?.activeTask
    ? state.missions.find((m) => m.id === selectedActor.activeTask!.mission_id)
    : selectedActor?.reviewTask
      ? state.missions.find((m) => m.id === selectedActor.reviewTask!.mission_id)
      : null;

  const getMissionCode = (missionId: string) =>
    state.missions.find((m) => m.id === missionId)?.code || '';

  const getAgentTokensToday = (agentId: string) =>
    state.token_stats?.by_agent.find((a) => a.agent_id === agentId)?.used ?? 0;

  return (
    <div
      ref={canvasRef}
      className="relative flex-1 overflow-hidden select-none flex items-center justify-center"
      style={{
        background: dark ? '#12100e' : '#dfd4c4',
        cursor: zoom > 1 ? (dragging ? 'grabbing' : 'grab') : 'default',
      }}
      onMouseDown={(e) => {
        if ((e.target as HTMLElement).closest('[data-actor],[data-hud]')) return;
        if (zoom <= 1) return;
        setDragging(true);
        dragRef.current = { startX: e.clientX - pan.x, startY: e.clientY - pan.y };
      }}
      onMouseMove={(e) => {
        if (!dragging) return;
        setPan(clampPan(e.clientX - dragRef.current.startX, e.clientY - dragRef.current.startY, zoom));
      }}
      onMouseUp={() => setDragging(false)}
      onMouseLeave={() => setDragging(false)}
    >
      {/* Zoomable 16:9 Stage (never crops at 100%, keeps character coordinates pixel-locked to chairs) */}
      <div
        className="relative aspect-[16/9] h-full max-w-full max-h-full shadow-2xl overflow-hidden"
        style={{
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          transformOrigin: 'center center',
          transition: dragging ? 'none' : 'transform 180ms ease-out',
        }}
      >
        <img
          src="/office/office-bg.jpg"
          alt="Văn phòng Chibi 2D"
          draggable={false}
          className="absolute inset-0 w-full h-full object-fill transition-opacity duration-300"
          style={{
            opacity: zone === 'office' ? 1 : 0,
            filter: dark ? 'brightness(0.72) contrast(1.06) sepia(0.12)' : 'none',
          }}
        />
        <img
          src="/office/plaza-bg.jpg"
          alt="Quảng trường Sân vườn"
          draggable={false}
          className="absolute inset-0 w-full h-full object-fill transition-opacity duration-300"
          style={{
            opacity: zone === 'plaza' ? 1 : 0,
            filter: dark ? 'brightness(0.72) contrast(1.06) sepia(0.12)' : 'none',
          }}
        />

        {/* Dynamic Chibi Actors */}
        {placedActors.map((p) => {
          const isVisible = p.zone === zone;
          const dimmed =
            deptFilter !== 'all' &&
            !p.agent.is_orchestrator &&
            p.agent.department_id !== deptFilter;
          const roam = !p.isWorking && !p.agent.is_orchestrator ? roamPositions[p.agent.id] : undefined;
          const curX = roam?.x ?? p.x;
          const curY = roam?.y ?? p.y;
          const isWalking = Boolean(roam?.walking);
          const faceLeft = Boolean(roam?.faceLeft);
          const spritePose = p.isWorking && !p.agent.is_orchestrator ? 'back' : 'front';
          const spriteSrc = `/office/sprites/${p.sprite}_${spritePose}.png`;

          const liveTool = liveTools[p.agent.id];
          const recentTool = liveTool && Date.now() - liveTool.ts < 15000 ? liveTool : null;
          const taskForBadge = p.activeTask ?? p.reviewTask;
          const projCode = taskForBadge ? getMissionCode(taskForBadge.mission_id) : '';
          const isSelected = selectedAgentId === p.agent.id;

          return (
            <div
              key={p.agent.id}
              data-actor="true"
              onClick={() => setSelectedAgentId(p.agent.id)}
              className={`group absolute flex flex-col items-center cursor-pointer ${
                isVisible ? '' : 'pointer-events-none opacity-0'
              }`}
              style={{
                left: `${curX}%`,
                top: `${curY}%`,
                transform: 'translate(-50%, -88%)',
                zIndex: isSelected ? 26 : 15,
                opacity: !isVisible ? 0 : dimmed ? 0.28 : 1,
                transition: 'left 1.65s ease-in-out, top 1.65s ease-in-out, opacity 220ms ease',
              }}
            >
              {/* Hover Tooltip Card (auto-flips downward near top edge) */}
              <div
                className={`pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity duration-150 absolute left-1/2 -translate-x-1/2 w-56 p-2.5 rounded-lg bg-[var(--card)] border border-[var(--border)] shadow-xl text-left z-40 ${
                  curY < 32 ? 'top-[calc(100%+8px)]' : 'bottom-[calc(100%+20px)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[var(--fg)]">
                  <span className="truncate">{p.agent.name}</span>
                  <span className="font-mono text-[10px] text-[var(--muted)]">
                    {projCode || 'RẢNH'}
                  </span>
                </div>
                <div className="text-[11px] text-[var(--muted)] mt-1 line-clamp-2">
                  {recentTool
                    ? `${TOOL_VI_LABELS[recentTool.tool] || recentTool.tool}${recentTool.target ? `: ${recentTool.target}` : ''}`
                    : p.activeTask
                      ? p.activeTask.title
                      : p.reviewTask
                        ? `Chờ duyệt: ${p.reviewTask.title}`
                        : `Đang nghỉ · ${roam?.seatLabel ?? p.seatLabel}`}
                </div>
                <div className="mt-1.5 pt-1.5 border-t border-[var(--border)] flex items-center justify-between font-mono text-[10px] text-[var(--muted)]">
                  <span className="truncate max-w-[130px]">{p.agent.model || 'Mặc định'}</span>
                  <span>
                    {p.queuedTasks.length > 0
                      ? `+${p.queuedTasks.length} chờ`
                      : `${getAgentTokensToday(p.agent.id).toLocaleString()} tok`}
                  </span>
                </div>
              </div>

              {/* Project Code Pill above head */}
              {projCode && (
                <div className="mb-0.5 px-1.5 py-0.5 rounded bg-[var(--card)]/95 border border-[var(--border)] font-mono text-[9.5px] font-semibold text-[var(--fg)] shadow-sm">
                  {projCode}
                </div>
              )}

              {/* Chibi Sprite */}
              <div
                className="relative w-[56px] h-[64px] transition-transform duration-150 group-hover:scale-105"
                style={{
                  animation: isWalking ? 'chibi-stride 0.42s ease-in-out infinite' : 'none',
                  filter: 'drop-shadow(0 4px 6px rgba(30,22,16,0.38))',
                }}
              >
                {(p.isWorking || isSelected) && (
                  <div
                    className="absolute -bottom-0.5 left-1/2 -translate-x-1/2 w-9 h-3 rounded-full pointer-events-none"
                    style={{
                      border: `1.5px solid ${isSelected ? 'var(--accent)' : p.deptColor}`,
                      background: isSelected ? 'rgba(109,40,217,0.2)' : 'rgba(16,185,129,0.16)',
                    }}
                  />
                )}
                <img
                  src={spriteSrc}
                  alt={p.agent.name}
                  draggable={false}
                  className="w-full h-full object-contain pointer-events-none"
                  style={{
                    transform: faceLeft ? 'scaleX(-1)' : 'none',
                    filter: p.hue ? `hue-rotate(${p.hue}deg)` : 'none',
                  }}
                />
              </div>

              {/* Nameplate + Queue Count */}
              <div className="mt-0.5 flex items-center gap-1">
                <span className="px-2 py-0.5 rounded-full bg-[var(--card)]/95 border border-[var(--border)] text-[10.5px] font-semibold text-[var(--fg)] shadow-sm inline-flex items-center gap-1.5 whitespace-nowrap">
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ background: p.reviewTask ? 'var(--warn)' : p.deptColor }}
                  />
                  {p.agent.name}
                </span>
                {p.queuedTasks.length > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-amber-100 border border-amber-500 text-amber-900 font-mono text-[9.5px] font-bold">
                    +{p.queuedTasks.length}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* TOP-LEFT HUD: Zone Switcher + Department Filter + Auto-Roam Toggle */}
      <div data-hud="true" className="absolute top-3 left-3 z-20 flex flex-wrap items-center gap-2">
        <div className="inline-flex p-0.5 rounded-full bg-[var(--card)]/92 backdrop-blur-md border border-[var(--border)] shadow-lg">
          <button
            onClick={() => setZone('office')}
            className={`px-3 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
              zone === 'office'
                ? 'bg-[var(--bg)] text-[var(--fg)] font-semibold'
                : 'text-[var(--muted)] hover:text-[var(--fg)]'
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--ok)]" />
            Văn phòng · {officeCount}
          </button>
          <button
            onClick={() => setZone('plaza')}
            className={`px-3 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
              zone === 'plaza'
                ? 'bg-[var(--bg)] text-[var(--fg)] font-semibold'
                : 'text-[var(--muted)] hover:text-[var(--fg)]'
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--warn)]" />
            Quảng trường · {plazaCount}
          </button>
        </div>

        {/* Department Filter */}
        <select
          value={deptFilter}
          onChange={(e) => setDeptFilter(e.target.value)}
          aria-label="Lọc theo phòng ban"
          className="h-8 px-3 rounded-full bg-[var(--card)]/92 backdrop-blur-md border border-[var(--border)] text-xs text-[var(--fg)] shadow-lg outline-none cursor-pointer"
        >
          <option value="all">Tất cả phòng ban</option>
          {state.departments.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>

        {/* Auto-Roam Toggle */}
        <button
          onClick={() => setAutoRoam((v) => !v)}
          className="h-8 px-3 rounded-full bg-[var(--card)]/92 backdrop-blur-md border border-[var(--border)] text-xs text-[var(--fg)] shadow-lg inline-flex items-center gap-1.5 cursor-pointer"
        >
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{ background: autoRoam ? 'var(--ok)' : 'var(--muted)' }}
          />
          Đi lại tự do: {autoRoam ? 'BẬT' : 'TẮT'}
        </button>

        {reviewCount > 0 && (
          <button
            onClick={onOpenApprovals}
            className="h-8 px-3 rounded-full bg-[var(--card)]/95 backdrop-blur-md border border-[var(--warn)] text-xs font-semibold text-[var(--fg)] shadow-lg inline-flex items-center gap-1.5 cursor-pointer"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--warn)]" />
            Cần duyệt ({reviewCount})
          </button>
        )}
      </div>

      {/* BOTTOM-LEFT HUD: Room Focus Camera Presets (Office only) */}
      {zone === 'office' && (
      <div
        data-hud="true"
        className="absolute bottom-3 left-3 z-20 inline-flex p-0.5 rounded-full bg-[var(--card)]/92 backdrop-blur-md border border-[var(--border)] shadow-lg"
      >
        {(
          [
            ['all', 'Toàn cảnh'],
            ['desks', 'Khu Bàn việc'],
            ['meeting', 'Phòng Họp'],
            ['cafe', 'Quầy Café'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            onClick={() => focusArea(k)}
            className={`px-2.5 py-1 rounded-full text-[11.5px] font-medium cursor-pointer ${
              camPreset === k
                ? 'bg-[var(--bg)] text-[var(--fg)] font-semibold'
                : 'text-[var(--muted)] hover:text-[var(--fg)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      )}

      {/* BOTTOM-RIGHT HUD: Zoom Controls (clamped >= 100%) */}
      <div
        data-hud="true"
        className="absolute bottom-3 right-3 z-20 inline-flex items-center gap-0.5 p-0.5 rounded-full bg-[var(--card)]/92 backdrop-blur-md border border-[var(--border)] shadow-lg"
      >
        <button
          onClick={() => stepZoom(-0.2)}
          className="w-7 h-7 rounded-full flex items-center justify-center text-sm font-semibold hover:bg-[var(--bg)] cursor-pointer"
          title="Thu nhỏ (−)"
        >
          −
        </button>
        <button
          onClick={() => focusArea('all')}
          className="min-w-[42px] text-center font-mono text-[11px] font-semibold text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
          title="Đặt lại 100%"
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          onClick={() => stepZoom(0.2)}
          className="w-7 h-7 rounded-full flex items-center justify-center text-sm font-semibold hover:bg-[var(--bg)] cursor-pointer"
          title="Phóng to (+)"
        >
          +
        </button>
      </div>

      {/* SLIDE-OVER RIGHT INSPECTOR DRAWER */}
      <aside
        data-hud="true"
        className={`absolute top-3 right-3 bottom-14 w-[340px] max-w-[calc(100%-24px)] rounded-xl bg-[var(--card)] border border-[var(--border)] shadow-2xl z-30 flex flex-col overflow-hidden transition-transform duration-200 ${
          selectedActor ? 'translate-x-0' : 'translate-x-[calc(100%+24px)] pointer-events-none'
        }`}
      >
        {selectedActor && (
          <>
            <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ background: selectedActor.deptColor }}
                />
                <div className="min-w-0">
                  <div className="font-semibold text-sm truncate">{selectedActor.agent.name}</div>
                  <div className="text-[11px] text-[var(--muted)] truncate">
                    {selectedActor.deptName} · {selectedActor.agent.role}
                  </div>
                </div>
              </div>
              <button
                onClick={() => setSelectedAgentId(null)}
                className="text-xs px-2 py-1 rounded-md bg-[var(--bg)] border border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
              >
                Đóng
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              <div className="grid grid-cols-2 gap-2">
                <div className="p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                  <div className="text-[10.5px] text-[var(--muted)]">Trạng thái</div>
                  <div className="text-xs font-semibold mt-0.5">
                    {selectedActor.isWorking
                      ? 'Đang làm việc'
                      : selectedActor.reviewTask
                        ? 'Chờ bạn duyệt'
                        : 'Đang nghỉ'}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                  <div className="text-[10.5px] text-[var(--muted)]">Mô hình AI</div>
                  <div className="text-xs font-mono font-semibold mt-0.5 truncate">
                    {selectedActor.agent.model || 'Mặc định'}
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                  <div className="text-[10.5px] text-[var(--muted)]">Token hôm nay</div>
                  <div className="text-xs font-mono font-semibold mt-0.5">
                    {getAgentTokensToday(selectedActor.agent.id).toLocaleString()} tok
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-[var(--bg)] border border-[var(--border)]">
                  <div className="text-[10.5px] text-[var(--muted)]">Vị trí</div>
                  <div className="text-xs font-semibold mt-0.5 truncate">
                    {roamPositions[selectedActor.agent.id]?.seatLabel ?? selectedActor.seatLabel}
                  </div>
                </div>
              </div>

              <div>
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--muted)] mb-1.5">
                  Đầu việc hiện tại {selectedMission ? `(${selectedMission.code})` : ''}
                </div>
                {selectedActor.activeTask || selectedActor.reviewTask ? (
                  <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)] text-xs text-[var(--fg)] space-y-1.5">
                    <div className="font-semibold">
                      {(selectedActor.activeTask ?? selectedActor.reviewTask)!.title}
                    </div>
                    <div className="text-[var(--muted)] whitespace-pre-wrap leading-relaxed max-h-40 overflow-y-auto">
                      {(selectedActor.activeTask
                        ? streamBuf[selectedActor.activeTask.id] ||
                          selectedActor.activeTask.result_md ||
                          'Đang xử lý...'
                        : selectedActor.reviewTask!.error ||
                          selectedActor.reviewTask!.result_md ||
                          'Đang chờ duyệt'
                      ).slice(0, 600)}
                    </div>
                  </div>
                ) : (
                  <div className="p-3 rounded-lg bg-[var(--bg)] border border-[var(--border)] text-xs text-[var(--muted)]">
                    Nhân sự hiện đang rảnh và sẵn sàng nhận việc mới.
                  </div>
                )}
              </div>

              <div>
                <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--muted)] mb-1.5">
                  Hàng đợi riêng ({selectedActor.queuedTasks.length})
                </div>
                {selectedActor.queuedTasks.length === 0 ? (
                  <div className="text-xs text-[var(--muted)]">Không có việc xếp hàng phía sau.</div>
                ) : (
                  <div className="space-y-1.5">
                    {selectedActor.queuedTasks.map((qt) => (
                      <div
                        key={qt.id}
                        className="p-2 rounded-lg bg-[var(--bg)] border border-[var(--border)] flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="truncate">{qt.title}</span>
                        <span className="font-mono text-[11px] font-semibold text-[var(--warn)] shrink-0">
                          {getMissionCode(qt.mission_id)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="px-4 py-3 border-t border-[var(--border)] flex items-center gap-2 shrink-0">
              {(selectedActor.activeTask || selectedActor.reviewTask) && (
                <button
                  onClick={() =>
                    onOpenTaskDetail((selectedActor.activeTask ?? selectedActor.reviewTask)!.id)
                  }
                  className="flex-1 text-xs py-1.5 rounded-md bg-[var(--bg)] border border-[var(--border)] text-[var(--fg)] font-medium cursor-pointer"
                >
                  Mở hồ sơ việc
                </button>
              )}
              {selectedActor.reviewTask && (
                <button
                  disabled={busyAction}
                  onClick={async () => {
                    setBusyAction(true);
                    try {
                      if (/hạn mức|token|budget/i.test(selectedActor.reviewTask!.error || '')) {
                        await api.overrideBudget(selectedActor.reviewTask!.id);
                      } else {
                        await api.approveTask(selectedActor.reviewTask!.id);
                      }
                      await onRefresh();
                    } finally {
                      setBusyAction(false);
                    }
                  }}
                  className="flex-1 text-xs py-1.5 rounded-md bg-[var(--ok)] text-white font-medium cursor-pointer disabled:opacity-50"
                >
                  {/hạn mức|token|budget/i.test(selectedActor.reviewTask.error || '')
                    ? 'Bỏ qua hạn mức'
                    : 'Duyệt kết quả'}
                </button>
              )}
            </div>
          </>
        )}
      </aside>
    </div>
  );
}
