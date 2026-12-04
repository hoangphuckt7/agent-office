import { useEffect, useState } from 'react';
import { api } from '../api';
import type { ProviderDTO, TokenStatsDTO } from '../types';

function fmtTok(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function fmtReset(unixSeconds: number | null): string {
  if (!unixSeconds) return '';
  const targetMs = unixSeconds * 1000;
  const diffMs = targetMs - Date.now();
  const d = new Date(targetMs);
  const hhmm = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  if (diffMs <= 0) return 'Đã reset';
  const totalMin = Math.round(diffMs / 60_000);
  if (totalMin < 60 * 24) {
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return `Reset sau ${h > 0 ? `${h}g ` : ''}${m}p (${hhmm})`;
  }
  const days = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
  return `Reset ${days[d.getDay()]} ${hhmm}`;
}

const PROV_COLORS = ['#3b82f6', '#f59e0b', '#10b981', '#8b5cf6', '#ec4899'];

export function TokenChartPopover({
  initialStats,
  providers,
  onClose,
}: {
  initialStats: TokenStatsDTO;
  providers: ProviderDTO[];
  onClose: () => void;
}) {
  const [win, setWin] = useState<'5h' | 'day' | 'week'>('day');
  const [stats, setStats] = useState<TokenStatsDTO>(initialStats);

  useEffect(() => {
    void api.getTokenStats(win).then(setStats).catch(() => {});
  }, [win, initialStats]);

  const maxUsed = Math.max(1, ...stats.by_agent.map((a) => a.used));
  const quotaList = Object.values(stats.provider_quotas ?? {});
  const cliQuotas = stats.cli_quotas ?? [];
  const winLabel = win === '5h' ? '5 giờ qua' : win === 'week' ? '7 ngày qua' : 'hôm nay';

  return (
    <div className="fixed right-4 top-24 w-[410px] max-w-[calc(100vw-2rem)] rounded-lg bg-[var(--card)] border border-[var(--border)] shadow-2xl z-40 overflow-hidden">
      <div className="px-4 py-3 border-b border-[var(--border)] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-semibold">Hạn mức & Biểu đồ Token ({winLabel})</div>
            <div className="text-[11px] text-[var(--muted)] truncate">
              {stats.exceeded_count > 0 || stats.warn_count > 0
                ? `${stats.warn_count} cảnh báo ≥80% · ${stats.exceeded_count} chạm trần 100%`
                : 'Tất cả nhân sự trong ngưỡng an toàn'}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-xs font-mono font-semibold">{stats.total_today.toLocaleString()}</span>
            <button
              onClick={onClose}
              className="text-sm text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer px-1 leading-none"
              title="Đóng"
            >
              ×
            </button>
          </div>
        </div>

        {/* Window Switcher: 5h / Today / 7d */}
        <div className="flex items-center gap-1 text-[11px]">
          {(
            [
              ['5h', '5 giờ'],
              ['day', 'Hôm nay'],
              ['week', '7 ngày'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setWin(k)}
              className={`px-2.5 py-1 rounded border cursor-pointer ${
                win === k
                  ? 'bg-[var(--bg)] border-[var(--accent)] text-[var(--fg)] font-medium'
                  : 'border-transparent text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="p-4 space-y-4 text-xs max-h-[68vh] overflow-y-auto">
        {/* 0A. Live Subscription / CLI Quotas (5h & Weekly % + Reset Timers) */}
        {cliQuotas.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[var(--muted)] font-medium">
              <span>Hạn mức Gói Thuê bao (CLI)</span>
              <span>% đã dùng · Reset</span>
            </div>
            {cliQuotas.map((cq) => {
              const barColor = (pct: number) => (pct >= 100 ? 'var(--err)' : pct >= 80 ? 'var(--warn)' : 'var(--ok)');
              return (
                <div key={cq.id ?? cq.cli} className="p-3 rounded-md bg-[var(--bg)] border border-[var(--border)] space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">
                      {cq.label}
                      {cq.plan_type ? (
                        <span className="ml-1.5 text-[10px] font-mono font-normal text-[var(--muted)] uppercase">
                          ({cq.plan_type})
                        </span>
                      ) : null}
                    </span>
                    <span className="text-[10px] text-[var(--muted)]">
                      {cq.updated_at ? new Date(cq.updated_at).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : ''}
                    </span>
                  </div>

                  {cq.primary && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] gap-2">
                        <span className="text-[var(--muted)]">Phiên {Math.round(cq.primary.window_minutes / 60)} giờ</span>
                        <span className="font-mono truncate">
                          {cq.primary.disabled ? (
                            <span className="text-[var(--err)]">Tạm khóa (hết trần tuần)</span>
                          ) : (
                            <>
                              <strong style={{ color: barColor(cq.primary.used_percent) }}>{Math.round(cq.primary.used_percent)}%</strong>
                              {cq.primary.resets_at ? (
                                <span className="text-[var(--muted)]"> · {fmtReset(cq.primary.resets_at)}</span>
                              ) : null}
                            </>
                          )}
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[var(--card)] border border-[var(--border)] overflow-hidden">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${Math.min(100, cq.primary.used_percent)}%`, background: barColor(cq.primary.used_percent) }}
                        />
                      </div>
                    </div>
                  )}

                  {cq.secondary && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] gap-2">
                        <span className="text-[var(--muted)]">Trần tuần (7 ngày)</span>
                        <span className="font-mono truncate">
                          <strong style={{ color: barColor(cq.secondary.used_percent) }}>{Math.round(cq.secondary.used_percent)}%</strong>
                          {cq.secondary.resets_at ? (
                            <span className="text-[var(--muted)]"> · {fmtReset(cq.secondary.resets_at)}</span>
                          ) : null}
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[var(--card)] border border-[var(--border)] overflow-hidden">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${Math.min(100, cq.secondary.used_percent)}%`, background: barColor(cq.secondary.used_percent) }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* 0B. Live Quota / Credit Headers from Gateway (9Router / OpenAI / Anthropic) */}
        {quotaList.length > 0 && (
          <div className="p-2.5 rounded-md bg-[var(--bg)] border border-[var(--border)] space-y-1.5">
            <div className="text-[11px] uppercase tracking-wider text-[var(--muted)] font-medium">
              Quota / Credit từ Gateway (Headers)
            </div>
            {quotaList.map((q) => {
              const pName = providers.find((p) => p.id === q.provider_id)?.name ?? q.provider_id;
              return (
                <div key={q.provider_id} className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-medium truncate">{pName}</span>
                  <span className="font-mono text-[var(--muted)] shrink-0">
                    {q.credits_remaining !== undefined
                      ? `Credit: ${q.credits_remaining}${q.credits_limit ? `/${q.credits_limit}` : ''}`
                      : ''}
                    {q.credits_remaining !== undefined && q.rate_remaining !== undefined ? ' · ' : ''}
                    {q.rate_remaining !== undefined
                      ? `Còn (${q.window_label ?? 'rate'}): ${q.rate_remaining}${q.rate_limit ? `/${q.rate_limit}` : ''}`
                      : ''}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {/* 1. Per-Agent Budget Bars */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[var(--muted)] font-medium">
            <span>Theo Nhân viên</span>
            <span>{win === 'day' ? 'Đã dùng / Trần ngày' : `Đã dùng (${winLabel})`}</span>
          </div>

          {stats.by_agent.length === 0 ? (
            <div className="text-[var(--muted)]">Chưa có nhân sự.</div>
          ) : (
            <div className="space-y-2.5">
              {stats.by_agent.map((a) => {
                const showDailyCap = win === 'day' && a.limit > 0;
                const widthPct = showDailyCap
                  ? Math.min(100, a.pct)
                  : a.used > 0
                    ? Math.max(8, Math.round((a.used / maxUsed) * 100))
                    : 0;
                const barColor = !showDailyCap
                  ? 'var(--accent)'
                  : a.status === 'exceeded'
                    ? 'var(--err)'
                    : a.status === 'warn'
                      ? 'var(--warn)'
                      : 'var(--ok)';
                const note =
                  showDailyCap && a.status === 'exceeded'
                    ? 'Chạm trần · Tạm dừng'
                    : showDailyCap && a.status === 'warn'
                      ? `Cảnh báo ${a.pct}%`
                      : '';
                return (
                  <div key={a.agent_id} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0 truncate">
                        <span className="font-medium">{a.name}</span>
                        <span className="ml-1 text-[11px] text-[var(--muted)]">{a.provider_name}</span>
                        {note && (
                          <span className="ml-1.5 text-[10px] font-medium" style={{ color: barColor }}>
                            · {note}
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-[11px] shrink-0 text-[var(--muted)]">
                        <strong className="text-[var(--fg)]">{fmtTok(a.used)}</strong>
                        {win === 'day' ? ` / ${a.limit > 0 ? fmtTok(a.limit) : '∞'}` : ''}
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-[var(--bg)] border border-[var(--border)] overflow-hidden">
                      <div className="h-full rounded-full transition-all" style={{ width: `${widthPct}%`, background: barColor }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 2. Provider Stacked Bar */}
        <div className="pt-3 border-t border-[var(--border)] space-y-2">
          <div className="text-[11px] uppercase tracking-wider text-[var(--muted)] font-medium">
            Tỉ trọng theo AI Provider
          </div>
          {stats.by_provider.length === 0 ? (
            <div className="text-[11px] text-[var(--muted)]">Chưa có lượt chạy trong khung này.</div>
          ) : (
            <>
              <div className="h-2 w-full rounded-full bg-[var(--bg)] border border-[var(--border)] overflow-hidden flex">
                {stats.by_provider.map((p, idx) => {
                  const pct = stats.total_today > 0 ? (p.used / stats.total_today) * 100 : 0;
                  return (
                    <div
                      key={p.provider_id}
                      style={{ width: `${pct}%`, background: PROV_COLORS[idx % PROV_COLORS.length] }}
                      title={`${p.name}: ${fmtTok(p.used)} (${Math.round(pct)}%)`}
                    />
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--muted)]">
                {stats.by_provider.map((p, idx) => (
                  <span key={p.provider_id} className="inline-flex items-center gap-1.5">
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{ background: PROV_COLORS[idx % PROV_COLORS.length] }}
                    />
                    {p.name} <strong className="font-mono text-[var(--fg)]">{fmtTok(p.used)}</strong>
                  </span>
                ))}
              </div>
            </>
          )}
        </div>

        {/* 3. By Mission */}
        <div className="pt-3 border-t border-[var(--border)] space-y-1.5">
          <div className="text-[11px] uppercase tracking-wider text-[var(--muted)] font-medium">
            Theo Dự án ({winLabel})
          </div>
          {stats.by_mission.length === 0 ? (
            <div className="text-[11px] text-[var(--muted)]">Chưa phát sinh token theo dự án.</div>
          ) : (
            <div className="space-y-1">
              {stats.by_mission.map((m) => (
                <div key={m.mission_id} className="flex items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                    <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: m.color }} />
                    <span className="font-mono text-[var(--muted)] shrink-0">{m.code}</span>
                    <span className="truncate">{m.title}</span>
                  </span>
                  <span className="font-mono text-[var(--fg)] shrink-0">{fmtTok(m.used)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
