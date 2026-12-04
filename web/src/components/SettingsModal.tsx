import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { OfficeState, ProviderType, ReasoningEffort, ResourceLane } from '../types';

interface Props {
  state: OfficeState;
  onClose: () => void;
  onRefresh: () => void;
}

type Tab = 'profile' | 'providers' | 'departments' | 'agents' | 'skills';

const DEFAULT_URLS: Record<ProviderType, string> = {
  gemini: 'https://generativelanguage.googleapis.com',
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  ollama: 'http://127.0.0.1:11434',
  codex_cli: '',
  agy_cli: '',
};

const DEFAULT_MODELS: Record<ProviderType, string> = {
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-sonnet-latest',
  ollama: 'qwen2.5:7b',
  codex_cli: 'gpt-5.3-codex',
  agy_cli: 'gemini-3.5-flash-lite',
};

function ModelCombobox({
  value,
  onChange,
  models,
  placeholder,
  required,
  inputCls,
}: {
  value: string;
  onChange: (v: string) => void;
  models: string[];
  placeholder: string;
  required?: boolean;
  inputCls: string;
}) {
  const [open, setOpen] = useState(false);
  const [typing, setTyping] = useState(false);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
  const wrapRef = useRef<HTMLDivElement>(null);

  const visible =
    typing && value.trim()
      ? models.filter((m) => m.toLowerCase().includes(value.trim().toLowerCase()))
      : models;

  function openMenu() {
    if (models.length === 0) return;
    const rect = wrapRef.current?.getBoundingClientRect();
    if (rect) {
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUp = spaceBelow < 230 && rect.top > spaceBelow;
      setMenuStyle({
        position: 'fixed',
        left: rect.left,
        width: rect.width,
        ...(openUp ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
      });
    }
    setOpen(true);
  }

  return (
    <div ref={wrapRef} className="relative">
      <input
        required={required}
        value={value}
        onFocus={() => {
          setTyping(false);
          openMenu();
        }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => {
          setTyping(true);
          onChange(e.target.value);
          openMenu();
        }}
        placeholder={placeholder}
        className={`${inputCls} font-mono pr-8`}
      />
      {models.length > 0 && (
        <button
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            setTyping(false);
            if (open) setOpen(false);
            else openMenu();
          }}
          className="absolute right-1.5 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer"
          title="Mở danh sách model"
        >
          ▾
        </button>
      )}
      {open && visible.length > 0 && (
        <div
          style={menuStyle}
          className="max-h-52 overflow-y-auto rounded-md bg-[var(--card)] border border-[var(--border)] shadow-2xl z-[60] py-1"
        >
          {visible.map((m) => (
            <button
              key={m}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                onChange(m);
                setTyping(false);
                setOpen(false);
              }}
              className={`w-full text-left px-3 py-1.5 text-xs font-mono cursor-pointer transition ${
                m === value
                  ? 'bg-[var(--bg)] text-[var(--accent)] font-medium'
                  : 'text-[var(--fg)] hover:bg-[var(--bg)]'
              }`}
            >
              {m}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function SettingsModal({ state, onClose, onRefresh }: Props) {
  const [tab, setTab] = useState<Tab>('providers');
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // --- Company profile & Telegram state ---
  const [officeName, setOfficeName] = useState(state.profile?.office_name ?? 'Văn phòng Trợ lý Agent');
  const [companyContext, setCompanyContext] = useState(state.profile?.company_context ?? '');
  const [tgToken, setTgToken] = useState('');
  const [tgChatId, setTgChatId] = useState(state.telegram?.chat_id ?? '');
  const [tgEnabled, setTgEnabled] = useState(Boolean(state.telegram?.enabled));
  const [tgTesting, setTgTesting] = useState(false);

  // --- Provider editor state ---
  const [pEditId, setPEditId] = useState<string | null>(state.providers[0]?.id ?? null);
  const [pType, setPType] = useState<ProviderType>('gemini');
  const [pName, setPName] = useState('');
  const [pBaseUrl, setPBaseUrl] = useState('');
  const [pApiKey, setPApiKey] = useState('');
  const [pModel, setPModel] = useState('');
  const [pEnabled, setPEnabled] = useState(true);
  const [pModels, setPModels] = useState<string[]>([]);
  const [pLoadingModels, setPLoadingModels] = useState(false);
  const [pTesting, setPTesting] = useState(false);

  // --- Department editor state ---
  const [dEditId, setDEditId] = useState<string | null>(state.departments[0]?.id ?? null);
  const [dName, setDName] = useState('');
  const [dDesc, setDDesc] = useState('');

  // --- Agent editor state ---
  const [aEditId, setAEditId] = useState<string | null>(state.agents[0]?.id ?? null);
  const [aName, setAName] = useState('');
  const [aRole, setARole] = useState('');
  const [aDeptId, setADeptId] = useState<string>('');
  const [aProvId, setAProvId] = useState<string>('');
  const [aModel, setAModel] = useState('');
  const [aEffort, setAEffort] = useState<ReasoningEffort>('default');
  const [aLane, setALane] = useState<ResourceLane>('api');
  const [aTokenLimit, setATokenLimit] = useState<string>('0');
  const [aFallbackProvId, setAFallbackProvId] = useState<string>('');
  const [aTools, setATools] = useState<string[]>([]);
  const [aSkills, setASkills] = useState<string[]>([]);
  const [aPrompt, setAPrompt] = useState('');
  const [aModels, setAModels] = useState<string[]>([]);
  const [aLoadingModels, setALoadingModels] = useState(false);

  // --- Skill editor state ---
  const [sEditId, setSEditId] = useState<string | null>(state.skills[0]?.id ?? null);
  const [sName, setSName] = useState('');
  const [sDesc, setSDesc] = useState('');
  const [sContent, setSContent] = useState('');
  const [sImporting, setSImporting] = useState(false);

  // Sync selected Provider into form
  useEffect(() => {
    if (!pEditId) return;
    const p = state.providers.find((x) => x.id === pEditId);
    if (!p) return;
    setPType(p.type);
    setPName(p.name);
    setPBaseUrl(p.base_url);
    setPApiKey('');
    setPModel(p.default_model);
    setPEnabled(Boolean(p.enabled));
    setPModels([]);
  }, [pEditId, state.providers]);

  // Sync selected Department into form
  useEffect(() => {
    if (!dEditId) return;
    const d = state.departments.find((x) => x.id === dEditId);
    if (!d) return;
    setDName(d.name);
    setDDesc(d.description);
  }, [dEditId, state.departments]);

  // Sync selected Agent into form
  useEffect(() => {
    if (!aEditId) return;
    const a = state.agents.find((x) => x.id === aEditId);
    if (!a) return;
    setAName(a.name);
    setARole(a.role);
    setADeptId(a.department_id ?? '');
    setAProvId(a.provider_id ?? state.providers[0]?.id ?? '');
    setAModel(a.model);
    setAEffort(a.reasoning_effort ?? 'default');
    setALane(a.default_lane);
    setATokenLimit(String(a.daily_token_limit ?? 0));
    setAFallbackProvId(a.fallback_provider_id ?? '');
    try {
      setATools(JSON.parse(a.tools_json || '[]'));
    } catch {
      setATools([]);
    }
    try {
      setASkills(JSON.parse(a.skills_json || '[]'));
    } catch {
      setASkills([]);
    }
    setAPrompt(a.system_prompt);
    setAModels([]);
  }, [aEditId, state.agents, state.providers]);

  // Sync selected Skill into form
  useEffect(() => {
    if (!sEditId) return;
    const s = state.skills.find((x) => x.id === sEditId);
    if (!s) return;
    setSName(s.name);
    setSDesc(s.description);
    setSContent(s.content);
  }, [sEditId, state.skills]);

  const show = (ok: boolean, text: string) => setNotice({ ok, text });

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api.updateProfile({ office_name: officeName, company_context: companyContext });
      await api.updateTelegram({
        bot_token: tgToken || undefined,
        chat_id: tgChatId,
        enabled: tgEnabled,
      });
      setTgToken('');
      show(true, 'Đã lưu Hồ sơ chung & cấu hình Telegram Bot.');
      onRefresh();
    } catch (err) {
      show(false, err instanceof Error ? err.message : String(err));
    }
  }

  async function handleTestTelegram() {
    setTgTesting(true);
    setNotice(null);
    try {
      if (tgToken.trim() || tgChatId.trim() !== (state.telegram?.chat_id ?? '')) {
        await api.updateTelegram({ bot_token: tgToken || undefined, chat_id: tgChatId, enabled: tgEnabled });
        setTgToken('');
      }
      const res = await api.testTelegram();
      if (res.detected_chat_id && !tgChatId.trim()) {
        setTgChatId(res.detected_chat_id);
      }
      show(res.ok, res.message);
      onRefresh();
    } catch (err) {
      show(false, err instanceof Error ? err.message : String(err));
    } finally {
      setTgTesting(false);
    }
  }

  // --- Provider Handlers ---
  function newProvider() {
    setPEditId(null);
    setPType('gemini');
    setPName('');
    setPBaseUrl(DEFAULT_URLS.gemini);
    setPApiKey('');
    setPModel(DEFAULT_MODELS.gemini);
    setPEnabled(true);
    setPModels([]);
    setNotice(null);
  }

  async function loadProviderModels() {
    setPLoadingModels(true);
    setNotice(null);
    try {
      const res = await api.fetchProviderModels({
        provider_id: pEditId,
        type: pType,
        base_url: pBaseUrl,
        api_key: pApiKey,
      });
      setPModels(res.models);
      if (res.models.length > 0 && !pModel) {
        setPModel(res.models[0]);
      }
      show(true, `Đã tải ${res.models.length} model từ ${pType}.`);
    } catch (err) {
      show(false, err instanceof Error ? err.message : String(err));
    } finally {
      setPLoadingModels(false);
    }
  }

  async function saveProvider(e: React.FormEvent) {
    e.preventDefault();
    try {
      const payload = {
        type: pType,
        name: pName,
        base_url: pBaseUrl,
        api_key: pApiKey,
        default_model: pModel,
        enabled: pEnabled,
      };
      if (pEditId) {
        await api.updateProvider(pEditId, payload);
        setPApiKey('');
        show(true, 'Đã lưu cấu hình Provider.');
      } else {
        const created = (await api.createProvider(payload)) as { id: string };
        setPEditId(created.id);
        show(true, 'Đã thêm Provider mới.');
      }
      onRefresh();
    } catch (err) {
      show(false, err instanceof Error ? err.message : String(err));
    }
  }

  async function testProvider() {
    if (!pEditId) return;
    setPTesting(true);
    setNotice(null);
    try {
      const res = await api.testProvider(pEditId);
      show(res.ok, res.message);
    } catch (err) {
      show(false, err instanceof Error ? err.message : String(err));
    } finally {
      setPTesting(false);
    }
  }

  async function removeProvider() {
    if (!pEditId) return;
    try {
      await api.deleteProvider(pEditId);
      const next = state.providers.find((x) => x.id !== pEditId);
      setPEditId(next?.id ?? null);
      show(true, 'Đã xóa Provider.');
      onRefresh();
    } catch (err) {
      show(false, err instanceof Error ? err.message : String(err));
    }
  }

  // --- Department Handlers ---
  function newDept() {
    setDEditId(null);
    setDName('');
    setDDesc('');
    setNotice(null);
  }

  async function saveDept(e: React.FormEvent) {
    e.preventDefault();
    try {
      if (dEditId) {
        await api.updateDepartment(dEditId, { name: dName, description: dDesc });
        show(true, 'Đã lưu Phòng ban.');
      } else {
        const created = (await api.createDepartment({ name: dName, description: dDesc })) as { id: string };
        setDEditId(created.id);
        show(true, 'Đã tạo Phòng ban mới.');
      }
      onRefresh();
    } catch (err) {
      show(false, err instanceof Error ? err.message : String(err));
    }
  }

  async function removeDept() {
    if (!dEditId) return;
    try {
      await api.deleteDepartment(dEditId);
      const next = state.departments.find((x) => x.id !== dEditId);
      setDEditId(next?.id ?? null);
      show(true, 'Đã xóa Phòng ban.');
      onRefresh();
    } catch (err) {
      show(false, err instanceof Error ? err.message : String(err));
    }
  }

  // --- Agent Handlers ---
  function newAgent() {
    setAEditId(null);
    setAName('');
    setARole('');
    setADeptId(state.departments[0]?.id ?? '');
    setAProvId(state.providers[0]?.id ?? '');
    setAModel('');
    setAEffort('default');
    setALane('api');
    setATokenLimit('0');
    setAFallbackProvId('');
    setATools([]);
    setASkills([]);
    setAPrompt('');
    setAModels([]);
    setNotice(null);
  }

  async function loadAgentModels() {
    if (!aProvId) return;
    setALoadingModels(true);
    setNotice(null);
    try {
      const res = await api.fetchProviderModels({ provider_id: aProvId });
      setAModels(res.models);
      show(true, `Đã tải ${res.models.length} model khả dụng.`);
    } catch (err) {
      show(false, err instanceof Error ? err.message : String(err));
    } finally {
      setALoadingModels(false);
    }
  }

  async function saveAgent(e: React.FormEvent) {
    e.preventDefault();
    try {
      const payload = {
        name: aName,
        role: aRole,
        department_id: aDeptId || null,
        provider_id: aProvId || null,
        model: aModel,
        reasoning_effort: aEffort,
        default_lane: aLane,
        daily_token_limit: Math.max(0, Number(aTokenLimit) || 0),
        fallback_provider_id: aFallbackProvId || null,
        tools: aTools,
        skills: aSkills,
        system_prompt: aPrompt,
      };
      if (aEditId) {
        await api.updateAgent(aEditId, payload);
        show(true, 'Đã lưu cấu hình nhân sự.');
      } else {
        const created = (await api.createAgent(payload)) as { id: string };
        setAEditId(created.id);
        show(true, 'Đã tuyển nhân sự mới.');
      }
      onRefresh();
    } catch (err) {
      show(false, err instanceof Error ? err.message : String(err));
    }
  }

  async function removeAgent() {
    if (!aEditId) return;
    try {
      await api.deleteAgent(aEditId);
      const next = state.agents.find((x) => x.id !== aEditId);
      setAEditId(next?.id ?? null);
      show(true, 'Đã xóa nhân sự.');
      onRefresh();
    } catch (err) {
      show(false, err instanceof Error ? err.message : String(err));
    }
  }

  // --- Skill Handlers ---
  function newSkill() {
    setSEditId(null);
    setSName('');
    setSDesc('');
    setSContent('');
    setNotice(null);
  }

  async function saveSkill(e: React.FormEvent) {
    e.preventDefault();
    try {
      if (sEditId) {
        await api.updateSkill(sEditId, { name: sName, description: sDesc, content: sContent });
        show(true, 'Đã lưu Skill.');
      } else {
        const created = (await api.createSkill({ name: sName, description: sDesc, content: sContent })) as { id: string };
        setSEditId(created.id);
        show(true, 'Đã tạo Skill mới.');
      }
      onRefresh();
    } catch (err) {
      show(false, err instanceof Error ? err.message : String(err));
    }
  }

  async function removeSkill() {
    if (!sEditId) return;
    try {
      await api.deleteSkill(sEditId);
      const next = state.skills.find((x) => x.id !== sEditId);
      setSEditId(next?.id ?? null);
      show(true, 'Đã xóa Skill.');
      onRefresh();
    } catch (err) {
      show(false, err instanceof Error ? err.message : String(err));
    }
  }

  async function importAntigravitySkills() {
    setSImporting(true);
    setNotice(null);
    try {
      const res = await api.importLocalSkills();
      show(true, `Đã import ${res.imported} skill mới từ Antigravity (tổng quét thấy ${res.total}, bỏ qua ${res.skipped} trùng tên).`);
      onRefresh();
    } catch (err) {
      show(false, err instanceof Error ? err.message : String(err));
    } finally {
      setSImporting(false);
    }
  }

  const editingProvider = pEditId ? state.providers.find((x) => x.id === pEditId) : null;
  const editingAgent = aEditId ? state.agents.find((x) => x.id === aEditId) : null;

  const inputCls =
    'w-full px-3 py-2 rounded-md bg-[var(--bg)] border border-[var(--border)] text-[var(--fg)] text-xs focus:outline-none focus:border-[var(--accent)] transition';

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-[1px] flex items-center justify-center p-4 z-50">
      <div className="w-full max-w-4xl h-[82vh] max-h-[680px] flex flex-col rounded-xl bg-[var(--card)] border border-[var(--border)] overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-5 h-13 border-b border-[var(--border)] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-4 min-w-0">
            <h3 className="text-sm font-semibold shrink-0">Cấu hình Văn phòng</h3>
            <div className="flex items-center p-0.5 rounded-lg bg-[var(--bg)] border border-[var(--border)] text-xs">
              {(
                [
                  ['profile', 'Hồ sơ chung'],
                  ['providers', `Providers (${state.providers.length})`],
                  ['departments', `Phòng ban (${state.departments.length})`],
                  ['agents', `Nhân sự (${state.agents.length})`],
                  ['skills', `Skills (${state.skills.length})`],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => {
                    setTab(k);
                    setNotice(null);
                  }}
                  className={`px-3 py-1 rounded-md font-medium cursor-pointer transition ${
                    tab === k
                      ? 'bg-[var(--card)] text-[var(--fg)]'
                      : 'text-[var(--muted)] hover:text-[var(--fg)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <button
            onClick={onClose}
            className="w-7 h-7 rounded-md flex items-center justify-center text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--bg)] cursor-pointer text-base leading-none"
            title="Đóng"
          >
            ×
          </button>
        </div>

        {/* Status Banner */}
        {notice && (
          <div
            className={`px-5 py-2 text-xs border-b border-[var(--border)] flex items-center justify-between shrink-0 ${
              notice.ok ? 'text-[var(--ok)] bg-[var(--bg)]' : 'text-[var(--err)] bg-[var(--bg)]'
            }`}
          >
            <span className="truncate">{notice.text}</span>
            <button onClick={() => setNotice(null)} className="text-[var(--muted)] hover:text-[var(--fg)] ml-3 cursor-pointer">
              ×
            </button>
          </div>
        )}

        {/* Master-Detail Body */}
        {tab === 'profile' ? (
          <form onSubmit={saveProfile} className="flex-1 min-h-0 flex flex-col bg-[var(--card)]">
            <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-5 max-w-2xl">
              <section className="space-y-3">
                <div>
                  <h4 className="text-sm font-semibold">1. Hồ sơ chung Văn phòng (Company Context)</h4>
                  <p className="text-xs text-[var(--muted)] mt-0.5">
                    Tự động nạp vào đầu hệ thống của mọi nhân viên (kể cả Điều phối trưởng) khi chạy dự án.
                  </p>
                </div>
                <div>
                  <label className="block text-xs text-[var(--muted)] mb-1">Tên Văn phòng / Thương hiệu</label>
                  <input
                    required
                    value={officeName}
                    onChange={(e) => setOfficeName(e.target.value)}
                    placeholder="VD: Kênh YouTube AI Thực Chiến"
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--muted)] mb-1">
                    Bối cảnh, đối tượng & quy tắc chung (nên gọn dưới 300–500 từ)
                  </label>
                  <textarea
                    rows={4}
                    value={companyContext}
                    onChange={(e) => setCompanyContext(e.target.value)}
                    placeholder="VD: Khán giả là người đi làm bận rộn, ưu tiên tiếng Việt tự nhiên, súc tích..."
                    className={`${inputCls} leading-relaxed`}
                  />
                </div>
              </section>

              <section className="pt-4 border-t border-[var(--border)] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-semibold">2. Kênh Telegram Bot (Điều khiển từ điện thoại)</h4>
                    <p className="text-xs text-[var(--muted)] mt-0.5">
                      Chạy nền bằng long-polling (0 tốn token, không cần mở port VPS). Hỗ trợ /new, /status, /pending & nút Duyệt.
                    </p>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-[var(--muted)] cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      checked={tgEnabled}
                      onChange={(e) => setTgEnabled(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                    <span>Bật Bot</span>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs text-[var(--muted)]">Bot Token (@BotFather)</label>
                      {state.telegram?.has_bot_token && (
                        <span className="text-[11px] font-mono text-[var(--ok)]">
                          Đã lưu: {state.telegram.bot_token_preview}
                        </span>
                      )}
                    </div>
                    <input
                      type="password"
                      value={tgToken}
                      onChange={(e) => setTgToken(e.target.value)}
                      placeholder={state.telegram?.has_bot_token ? 'Để trống nếu giữ nguyên token cũ...' : '123456:ABC...'}
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[var(--muted)] mb-1">Chat ID được phép điều khiển</label>
                    <input
                      value={tgChatId}
                      onChange={(e) => setTgChatId(e.target.value)}
                      placeholder="Nhắn /start cho bot rồi bấm Test để tự lấy"
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                </div>
              </section>
            </div>
            <div className="px-5 py-3 border-t border-[var(--border)] bg-[var(--bg)] flex items-center justify-between shrink-0">
              <button
                type="button"
                onClick={handleTestTelegram}
                disabled={tgTesting}
                className="text-xs px-3 py-1.5 rounded-md border border-[var(--border)] bg-[var(--card)] text-[var(--fg)] hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer"
              >
                {tgTesting ? 'Đang kiểm tra...' : 'Test Telegram / Tự lấy Chat ID'}
              </button>
              <button
                type="submit"
                className="text-xs px-4 py-1.5 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 cursor-pointer"
              >
                Lưu Hồ sơ & Kênh kết nối
              </button>
            </div>
          </form>
        ) : (
        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* LEFT MASTER LIST */}
          <aside className="w-64 sm:w-72 border-r border-[var(--border)] bg-[var(--bg)] flex flex-col shrink-0 min-h-0">
            <div className="px-3.5 py-2.5 border-b border-[var(--border)] flex items-center justify-between gap-1.5 shrink-0">
              <span className="text-[11px] uppercase tracking-wider text-[var(--muted)] font-medium truncate">
                {tab === 'providers'
                  ? 'Nhà cung cấp'
                  : tab === 'departments'
                    ? 'Danh sách phòng'
                    : tab === 'agents'
                      ? 'Vị trí / Agents'
                      : 'Kho Skills'}
              </span>
              <div className="flex items-center gap-1 shrink-0">
                {tab === 'skills' && (
                  <button
                    onClick={importAntigravitySkills}
                    disabled={sImporting}
                    title="Import tự động các SKILL.md đã cài trong Antigravity (~/.gemini/config)"
                    className="text-[11px] px-2 py-1 rounded-md border border-[var(--border)] bg-[var(--card)] text-[var(--fg)] hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer"
                  >
                    {sImporting ? '...' : 'Import'}
                  </button>
                )}
                <button
                  onClick={
                    tab === 'providers'
                      ? newProvider
                      : tab === 'departments'
                        ? newDept
                        : tab === 'agents'
                          ? newAgent
                          : newSkill
                  }
                  className="text-xs px-2 py-1 rounded-md border border-[var(--border)] bg-[var(--card)] text-[var(--fg)] hover:border-[var(--accent)] cursor-pointer"
                >
                  + Thêm
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1">
              {tab === 'providers' &&
                state.providers.map((p) => {
                  const sel = pEditId === p.id;
                  return (
                    <button
                      key={p.id}
                      onClick={() => {
                        setPEditId(p.id);
                        setNotice(null);
                      }}
                      className={`w-full text-left px-3 py-2.5 rounded-lg border transition cursor-pointer ${
                        sel
                          ? 'bg-[var(--card)] border-[var(--accent)]'
                          : 'border-transparent hover:bg-[var(--card)]/60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium truncate">{p.name}</span>
                        <span
                          className="w-1.5 h-1.5 rounded-full shrink-0"
                          style={{ background: p.enabled ? 'var(--ok)' : 'var(--muted)' }}
                          title={p.enabled ? 'Đang bật' : 'Đang tắt'}
                        />
                      </div>
                      <div className="text-[11px] text-[var(--muted)] font-mono truncate mt-0.5">
                        {p.default_model}
                      </div>
                    </button>
                  );
                })}

              {tab === 'departments' &&
                state.departments.map((d) => {
                  const sel = dEditId === d.id;
                  const count = state.agents.filter((a) => a.department_id === d.id).length;
                  return (
                    <button
                      key={d.id}
                      onClick={() => {
                        setDEditId(d.id);
                        setNotice(null);
                      }}
                      className={`w-full text-left px-3 py-2.5 rounded-lg border transition cursor-pointer ${
                        sel
                          ? 'bg-[var(--card)] border-[var(--accent)]'
                          : 'border-transparent hover:bg-[var(--card)]/60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium truncate">{d.name}</span>
                        <span className="text-[11px] font-mono text-[var(--muted)] shrink-0">{count}</span>
                      </div>
                      <div className="text-[11px] text-[var(--muted)] truncate mt-0.5">
                        {d.description || 'Chưa có mô tả'}
                      </div>
                    </button>
                  );
                })}

              {tab === 'agents' &&
                state.agents.map((a) => {
                  const sel = aEditId === a.id;
                  const dept = state.departments.find((d) => d.id === a.department_id);
                  return (
                    <button
                      key={a.id}
                      onClick={() => {
                        setAEditId(a.id);
                        setNotice(null);
                      }}
                      className={`w-full text-left px-3 py-2.5 rounded-lg border transition cursor-pointer ${
                        sel
                          ? 'bg-[var(--card)] border-[var(--accent)]'
                          : 'border-transparent hover:bg-[var(--card)]/60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium truncate">
                          {a.name}
                          {a.is_orchestrator ? <span className="ml-1 text-[10px] text-[var(--accent)]">★</span> : null}
                        </span>
                        <span className="text-[10px] font-mono text-[var(--muted)] shrink-0">{a.default_lane}</span>
                      </div>
                      <div className="text-[11px] text-[var(--muted)] truncate mt-0.5">
                        {dept?.name ?? 'Ban Điều hành'} · {a.model || 'mặc định'}
                      </div>
                    </button>
                  );
                })}

              {tab === 'skills' &&
                (state.skills.length === 0 ? (
                  <div className="p-3 text-xs text-[var(--muted)] space-y-2 text-center">
                    <div>Chưa có skill nào.</div>
                    <button
                      onClick={importAntigravitySkills}
                      className="px-2.5 py-1.5 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] font-medium cursor-pointer"
                    >
                      Import từ Antigravity
                    </button>
                  </div>
                ) : (
                  state.skills.map((s) => {
                    const sel = sEditId === s.id;
                    return (
                      <button
                        key={s.id}
                        onClick={() => {
                          setSEditId(s.id);
                          setNotice(null);
                        }}
                        className={`w-full text-left px-3 py-2.5 rounded-lg border transition cursor-pointer ${
                          sel
                            ? 'bg-[var(--card)] border-[var(--accent)]'
                            : 'border-transparent hover:bg-[var(--card)]/60'
                        }`}
                      >
                        <div className="text-xs font-medium truncate">{s.name}</div>
                        <div className="text-[11px] text-[var(--muted)] truncate mt-0.5">
                          {s.description || 'Sổ tay nghiệp vụ (Markdown)'}
                        </div>
                      </button>
                    );
                  })
                ))}
            </div>
          </aside>

          {/* RIGHT DETAIL EDITOR */}
          <div className="flex-1 min-w-0 flex flex-col min-h-0 bg-[var(--card)]">
            {/* TAB 1: PROVIDER EDITOR */}
            {tab === 'providers' && (
              <form onSubmit={saveProvider} className="flex-1 min-h-0 flex flex-col">
                <div className="flex-1 overflow-hidden p-5 space-y-3.5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-sm font-semibold">
                      {pEditId ? `Chỉnh sửa: ${editingProvider?.name ?? ''}` : 'Thêm AI Provider mới'}
                    </h4>
                    <label className="inline-flex items-center gap-2 text-xs text-[var(--muted)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={pEnabled}
                        onChange={(e) => setPEnabled(e.target.checked)}
                        className="accent-[var(--accent)]"
                      />
                      <span>Kích hoạt</span>
                    </label>
                  </div>

                  {/* Step 1: Type & Name */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-[var(--muted)] mb-1.5">1. Loại Provider</label>
                      <select
                        value={pType}
                        onChange={(e) => {
                          const nextType = e.target.value as ProviderType;
                          setPType(nextType);
                          if (!pEditId) {
                            setPBaseUrl(DEFAULT_URLS[nextType]);
                            setPModel(DEFAULT_MODELS[nextType]);
                          }
                          setPModels([]);
                        }}
                        className={inputCls}
                      >
                        <option value="gemini">Google Gemini API</option>
                        <option value="openai">OpenAI / Compatible</option>
                        <option value="anthropic">Anthropic Claude API</option>
                        <option value="ollama">Ollama Local</option>
                        <option value="codex_cli">Codex CLI (gói thuê bao)</option>
                        <option value="agy_cli">Antigravity CLI — agy (gói thuê bao)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs text-[var(--muted)] mb-1.5">Tên hiển thị</label>
                      <input
                        required
                        value={pName}
                        onChange={(e) => setPName(e.target.value)}
                        placeholder={
                          pType === 'codex_cli'
                            ? 'VD: Codex (Gói thuê bao)'
                            : pType === 'agy_cli'
                              ? 'VD: Antigravity (Google AI)'
                              : 'VD: Gemini cá nhân'
                        }
                        className={inputCls}
                      />
                    </div>
                  </div>

                  {pType === 'codex_cli' || pType === 'agy_cli' ? (
                    <div className="p-3 rounded-md bg-[var(--bg)] border border-[var(--border)] text-[11px] text-[var(--muted)] leading-relaxed">
                      <strong className="text-[var(--fg)]">Chế độ Local CLI:</strong> Dùng trực tiếp phiên đăng nhập chính chủ của{' '}
                      <code className="font-mono">{pType === 'codex_cli' ? 'codex' : 'agy'}</code> trên máy bạn — không cần nhập Base URL hay API Key.
                      {pType === 'codex_cli' ? ' Hạn mức % 5 giờ & tuần sẽ tự động đồng bộ vào Biểu đồ Token.' : ''}
                    </div>
                  ) : (
                    <>
                      {/* Step 2: Base URL */}
                      <div>
                        <label className="block text-xs text-[var(--muted)] mb-1.5">2. Base URL</label>
                        <input
                          value={pBaseUrl}
                          onChange={(e) => setPBaseUrl(e.target.value)}
                          placeholder={DEFAULT_URLS[pType]}
                          className={`${inputCls} font-mono`}
                        />
                      </div>

                      {/* Step 3: API Key */}
                      <div>
                        <div className="flex items-center justify-between mb-1.5">
                          <label className="text-xs text-[var(--muted)]">
                            3. API Key {pType === 'ollama' ? '(không cần cho Ollama local)' : ''}
                          </label>
                          {editingProvider?.has_api_key && (
                            <span className="text-[11px] font-mono text-[var(--ok)]">
                              Đã lưu: {editingProvider.api_key_preview}
                            </span>
                          )}
                        </div>
                        <input
                          type="password"
                          value={pApiKey}
                          onChange={(e) => setPApiKey(e.target.value)}
                          placeholder={editingProvider?.has_api_key ? 'Để trống nếu giữ nguyên key đã lưu...' : 'Nhập API key...'}
                          className={`${inputCls} font-mono`}
                        />
                      </div>
                    </>
                  )}

                  {/* Step 4: Load & Choose Model */}
                  <div className="pt-1 border-t border-[var(--border)] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs text-[var(--muted)]">
                        {pType === 'codex_cli' || pType === 'agy_cli'
                          ? '2. Model tùy chọn (để trống = mặc định của CLI)'
                          : '4. Model mặc định'}
                      </label>
                      <button
                        type="button"
                        onClick={loadProviderModels}
                        disabled={pLoadingModels}
                        className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[var(--fg)] hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer"
                      >
                        <span>↻</span>
                        <span>{pLoadingModels ? 'Đang tải...' : 'Tải danh sách model'}</span>
                      </button>
                    </div>

                    <ModelCombobox
                      required={pType !== 'codex_cli' && pType !== 'agy_cli'}
                      value={pModel}
                      onChange={setPModel}
                      models={pModels}
                      placeholder={pModels.length > 0 ? `Chọn hoặc tìm trong ${pModels.length} model...` : DEFAULT_MODELS[pType]}
                      inputCls={inputCls}
                    />
                  </div>
                </div>

                {/* Footer */}
                <div className="px-5 py-3 border-t border-[var(--border)] bg-[var(--bg)] flex items-center justify-between gap-2 shrink-0">
                  <div className="flex items-center gap-2">
                    {pEditId && (
                      <>
                        <button
                          type="button"
                          onClick={testProvider}
                          disabled={pTesting}
                          className="text-xs px-3 py-1.5 rounded-md border border-[var(--border)] bg-[var(--card)] text-[var(--fg)] hover:border-[var(--border-hover)] disabled:opacity-50 cursor-pointer"
                        >
                          {pTesting ? 'Đang test...' : 'Test kết nối'}
                        </button>
                        <button
                          type="button"
                          onClick={removeProvider}
                          className="text-xs px-3 py-1.5 rounded-md border border-transparent text-[var(--err)] hover:border-[var(--err)] cursor-pointer"
                        >
                          Xóa
                        </button>
                      </>
                    )}
                  </div>
                  <button
                    type="submit"
                    className="text-xs px-4 py-1.5 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 cursor-pointer"
                  >
                    {pEditId ? 'Lưu thay đổi' : 'Thêm Provider'}
                  </button>
                </div>
              </form>
            )}

            {/* TAB 2: DEPARTMENT EDITOR */}
            {tab === 'departments' && (
              <form onSubmit={saveDept} className="flex-1 min-h-0 flex flex-col">
                <div className="flex-1 overflow-hidden p-5 space-y-4">
                  <h4 className="text-sm font-semibold">{dEditId ? 'Chỉnh sửa Phòng ban' : 'Tạo Phòng ban mới'}</h4>
                  <div>
                    <label className="block text-xs text-[var(--muted)] mb-1.5">Tên phòng ban</label>
                    <input
                      required
                      value={dName}
                      onChange={(e) => setDName(e.target.value)}
                      placeholder="VD: Phòng Sản xuất YouTube"
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-[var(--muted)] mb-1.5">Mô tả chức năng</label>
                    <textarea
                      rows={4}
                      value={dDesc}
                      onChange={(e) => setDDesc(e.target.value)}
                      placeholder="Chuyên trách mảng việc nào trong văn phòng..."
                      className={inputCls}
                    />
                  </div>
                </div>
                <div className="px-5 py-3 border-t border-[var(--border)] bg-[var(--bg)] flex items-center justify-between shrink-0">
                  <div>
                    {dEditId && (
                      <button
                        type="button"
                        onClick={removeDept}
                        className="text-xs px-3 py-1.5 rounded-md border border-transparent text-[var(--err)] hover:border-[var(--err)] cursor-pointer"
                      >
                        Xóa phòng ban
                      </button>
                    )}
                  </div>
                  <button
                    type="submit"
                    className="text-xs px-4 py-1.5 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 cursor-pointer"
                  >
                    {dEditId ? 'Lưu thay đổi' : 'Tạo phòng ban'}
                  </button>
                </div>
              </form>
            )}

            {/* TAB 3: AGENT EDITOR */}
            {tab === 'agents' && (
              <form onSubmit={saveAgent} className="flex-1 min-h-0 flex flex-col">
                <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-5">
                  <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--border)]">
                    <h4 className="text-sm font-semibold truncate">
                      {aEditId ? `Chỉnh sửa: ${editingAgent?.name ?? ''}` : 'Tuyển nhân sự (Agent) mới'}
                    </h4>
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-[var(--bg)] border border-[var(--border)] text-[var(--muted)] shrink-0">
                      lane:{aLane}
                    </span>
                  </div>

                  {/* 1. Identity & Placement */}
                  <section className="space-y-3">
                    <div className="text-[11px] uppercase tracking-wider text-[var(--muted)] font-semibold">
                      1. Thông tin & Vị trí
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs text-[var(--muted)] mb-1">Tên vị trí</label>
                        <input
                          required
                          value={aName}
                          onChange={(e) => setAName(e.target.value)}
                          placeholder="VD: Biên kịch Shorts"
                          className={inputCls}
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--muted)] mb-1">Vai trò ngắn</label>
                        <input
                          value={aRole}
                          onChange={(e) => setARole(e.target.value)}
                          placeholder="Scriptwriter"
                          className={inputCls}
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--muted)] mb-1">Thuộc phòng ban</label>
                        <select
                          value={aDeptId}
                          onChange={(e) => setADeptId(e.target.value)}
                          className={inputCls}
                        >
                          <option value="">Ban Điều hành (không thuộc phòng)</option>
                          {state.departments.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--muted)] mb-1">Khe tài nguyên mặc định</label>
                        <select
                          value={aLane}
                          onChange={(e) => setALane(e.target.value as ResourceLane)}
                          className={inputCls}
                        >
                          <option value="api">api — Gọi Cloud API</option>
                          <option value="cpu">cpu — Xử lý CPU nặng</option>
                          <option value="gpu">gpu — Render / Ollama local</option>
                        </select>
                      </div>
                    </div>
                  </section>

                  {/* 2. Model & Token Guard */}
                  <section className="pt-4 border-t border-[var(--border)] space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[11px] uppercase tracking-wider text-[var(--muted)] font-semibold">
                        2. Mô hình AI & Hạn mức Token
                      </div>
                      <button
                        type="button"
                        onClick={loadAgentModels}
                        disabled={aLoadingModels || !aProvId}
                        className="text-[11px] px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--bg)] text-[var(--fg)] hover:border-[var(--accent)] disabled:opacity-50 cursor-pointer"
                      >
                        {aLoadingModels ? 'Đang tải...' : 'Tải model từ Provider'}
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs text-[var(--muted)] mb-1">AI Provider</label>
                        <select
                          value={aProvId}
                          onChange={(e) => {
                            setAProvId(e.target.value);
                            setAModels([]);
                          }}
                          className={inputCls}
                        >
                          {state.providers.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.type})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--muted)] mb-1">Model (trống = mặc định)</label>
                        <ModelCombobox
                          value={aModel}
                          onChange={setAModel}
                          models={aModels}
                          placeholder={aModels.length > 0 ? `Chọn hoặc tìm trong ${aModels.length} model...` : 'gemini-2.5-flash'}
                          inputCls={inputCls}
                        />
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--muted)] mb-1">Mức độ suy luận (Reasoning Effort)</label>
                        <select
                          value={aEffort}
                          onChange={(e) => setAEffort(e.target.value as ReasoningEffort)}
                          className={inputCls}
                        >
                          <option value="default">Mặc định theo model</option>
                          <option value="low">Thấp — Nhanh, tiết kiệm token</option>
                          <option value="medium">Trung bình — Cân bằng</option>
                          <option value="high">Cao — Suy luận sâu</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs text-[var(--muted)] mb-1">Trần token / ngày (0 = không giới hạn)</label>
                        <input
                          type="number"
                          min={0}
                          step={5000}
                          value={aTokenLimit}
                          onChange={(e) => setATokenLimit(e.target.value)}
                          placeholder="0"
                          className={`${inputCls} font-mono`}
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="block text-xs text-[var(--muted)] mb-1">Provider dự phòng (khi 429 / hết quota)</label>
                        <select
                          value={aFallbackProvId}
                          onChange={(e) => setAFallbackProvId(e.target.value)}
                          className={inputCls}
                        >
                          <option value="">Không dùng dự phòng</option>
                          {state.providers.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.default_model || p.type})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </section>

                  {/* 3. Tools & Skills (pill toggles, no nested scrollbox) */}
                  <section className="pt-4 border-t border-[var(--border)] space-y-3">
                    <div className="text-[11px] uppercase tracking-wider text-[var(--muted)] font-semibold">
                      3. Quyền công cụ & Skills trang bị
                    </div>

                    <div>
                      <div className="text-xs text-[var(--muted)] mb-1.5">Công cụ (Workspace & Web)</div>
                      <div className="flex flex-wrap gap-2">
                        {(
                          [
                            ['fetch_url', 'Đọc trang web', 'Tải và trích xuất nội dung từ URL web'],
                            ['list_files', 'Xem thư mục', 'Liệt kê file trong thư mục workspace'],
                            ['read_file', 'Đọc file', 'Đọc nội dung file trong thư mục workspace'],
                            ['write_file', 'Ghi / Xuất file', 'Lưu nội dung thành file trong thư mục workspace'],
                          ] as const
                        ).map(([tid, label, tip]) => {
                          const on = aTools.includes(tid);
                          return (
                            <button
                              key={tid}
                              type="button"
                              title={tip}
                              onClick={() =>
                                setATools((prev) =>
                                  prev.includes(tid) ? prev.filter((x) => x !== tid) : [...prev, tid]
                                )
                              }
                              className={`text-xs px-2.5 py-1 rounded-md border cursor-pointer transition ${
                                on
                                  ? 'bg-[var(--bg)] border-[var(--accent)] text-[var(--fg)] font-medium'
                                  : 'bg-[var(--bg)] border-[var(--border)] text-[var(--muted)] hover:border-[var(--border-hover)]'
                              }`}
                            >
                              {on ? '✓ ' : ''}
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="text-xs text-[var(--muted)]">Skills trang bị ({aSkills.length})</span>
                        {state.skills.length === 0 && (
                          <button
                            type="button"
                            onClick={() => setTab('skills')}
                            className="text-[11px] text-[var(--accent)] hover:underline cursor-pointer"
                          >
                            Mở kho Skills để thêm/import →
                          </button>
                        )}
                      </div>
                      {state.skills.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {state.skills.map((s) => {
                            const on = aSkills.includes(s.id);
                            return (
                              <button
                                key={s.id}
                                type="button"
                                title={s.description}
                                onClick={() =>
                                  setASkills((prev) =>
                                    prev.includes(s.id) ? prev.filter((x) => x !== s.id) : [...prev, s.id]
                                  )
                                }
                                className={`text-[11px] font-mono px-2.5 py-1 rounded-md border cursor-pointer transition ${
                                  on
                                    ? 'bg-[var(--bg)] border-[var(--accent)] text-[var(--fg)] font-medium'
                                    : 'bg-[var(--bg)] border-[var(--border)] text-[var(--muted)] hover:border-[var(--border-hover)]'
                                }`}
                              >
                                {on ? '✓ ' : ''}
                                {s.name}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </section>

                  {/* 4. System Prompt */}
                  <section className="pt-4 border-t border-[var(--border)] space-y-2 pb-1">
                    <div className="text-[11px] uppercase tracking-wider text-[var(--muted)] font-semibold">
                      4. System Prompt (Nhiệm vụ & Phong cách)
                    </div>
                    <textarea
                      rows={5}
                      value={aPrompt}
                      onChange={(e) => setAPrompt(e.target.value)}
                      placeholder="Mô tả cách vị trí này xử lý công việc..."
                      className={`${inputCls} leading-relaxed`}
                    />
                  </section>
                </div>

                <div className="px-5 py-3 border-t border-[var(--border)] bg-[var(--bg)] flex items-center justify-between shrink-0">
                  <div>
                    {aEditId && !editingAgent?.is_orchestrator && (
                      <button
                        type="button"
                        onClick={removeAgent}
                        className="text-xs px-3 py-1.5 rounded-md border border-transparent text-[var(--err)] hover:border-[var(--err)] cursor-pointer"
                      >
                        Xóa nhân sự
                      </button>
                    )}
                  </div>
                  <button
                    type="submit"
                    className="text-xs px-4 py-1.5 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 cursor-pointer"
                  >
                    {aEditId ? 'Lưu nhân sự' : 'Tuyển nhân sự'}
                  </button>
                </div>
              </form>
            )}

            {/* TAB 4: SKILL EDITOR */}
            {tab === 'skills' && (
              <form onSubmit={saveSkill} className="flex-1 min-h-0 flex flex-col">
                <div className="flex-1 min-h-0 overflow-hidden p-5 flex flex-col gap-3">
                  <h4 className="text-sm font-semibold shrink-0">
                    {sEditId ? `Chỉnh sửa Skill: ${sName}` : 'Tạo Skill mới (Sổ tay nghiệp vụ)'}
                  </h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 shrink-0">
                    <div>
                      <label className="block text-xs text-[var(--muted)] mb-1">Tên Skill</label>
                      <input
                        required
                        value={sName}
                        onChange={(e) => setSName(e.target.value)}
                        placeholder="VD: ponytail / viet-kich-ban-shorts"
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-[var(--muted)] mb-1">Mô tả ngắn</label>
                      <input
                        value={sDesc}
                        onChange={(e) => setSDesc(e.target.value)}
                        placeholder="Khi nào nhân viên nên áp dụng skill này..."
                        className={inputCls}
                      />
                    </div>
                  </div>
                  <div className="flex-1 min-h-0 flex flex-col">
                    <label className="block text-xs text-[var(--muted)] mb-1 shrink-0">
                      Nội dung hướng dẫn (Markdown / SKILL.md)
                    </label>
                    <textarea
                      required
                      value={sContent}
                      onChange={(e) => setSContent(e.target.value)}
                      placeholder="Dán nội dung SKILL.md hoặc viết quy trình chuẩn từng bước..."
                      className={`${inputCls} flex-1 min-h-0 font-mono leading-relaxed resize-none`}
                    />
                  </div>
                </div>
                <div className="px-5 py-3 border-t border-[var(--border)] bg-[var(--bg)] flex items-center justify-between shrink-0">
                  <div>
                    {sEditId && (
                      <button
                        type="button"
                        onClick={removeSkill}
                        className="text-xs px-3 py-1.5 rounded-md border border-transparent text-[var(--err)] hover:border-[var(--err)] cursor-pointer"
                      >
                        Xóa Skill
                      </button>
                    )}
                  </div>
                  <button
                    type="submit"
                    className="text-xs px-4 py-1.5 rounded-md bg-[var(--accent)] text-[var(--accent-fg)] font-medium hover:opacity-90 cursor-pointer"
                  >
                    {sEditId ? 'Lưu Skill' : 'Tạo Skill'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
        )}
      </div>
    </div>
  );
}
