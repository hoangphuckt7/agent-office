export type ProviderType = 'gemini' | 'openai' | 'anthropic' | 'ollama' | 'codex_cli' | 'agy_cli';
export type ResourceLane = 'api' | 'cpu' | 'gpu';
export type ReasoningEffort = 'default' | 'low' | 'medium' | 'high';
export type TaskStatus = 'queued' | 'in_progress' | 'review' | 'done' | 'failed';

export interface ProviderDTO {
  id: string;
  type: ProviderType;
  name: string;
  base_url: string;
  default_model: string;
  enabled: number;
  has_api_key: boolean;
  api_key_preview: string;
}

export interface DepartmentDTO {
  id: string;
  name: string;
  description: string;
  sort_order: number;
}

export interface SkillDTO {
  id: string;
  name: string;
  description: string;
  content: string;
  source_path: string;
  created_at: string;
}

export interface AgentDTO {
  id: string;
  department_id: string | null;
  name: string;
  role: string;
  system_prompt: string;
  provider_id: string | null;
  model: string;
  reasoning_effort: ReasoningEffort;
  default_lane: ResourceLane;
  tools_json: string;
  skills_json: string;
  daily_token_limit: number;
  fallback_provider_id: string | null;
  status: 'idle' | 'working' | 'waiting';
  is_orchestrator: number;
}

export interface MissionDTO {
  id: string;
  code: string;
  title: string;
  description: string;
  color: string;
  status: 'active' | 'done' | 'failed';
  created_at: string;
}

export interface TaskDTO {
  id: string;
  mission_id: string;
  department_id: string | null;
  assigned_agent_id: string | null;
  stage: number;
  depends_on_json: string;
  resource_lane: ResourceLane;
  priority: number;
  title: string;
  delegated_prompt: string;
  status: TaskStatus;
  requires_approval: number;
  result_md: string;
  error: string;
  created_at: string;
  updated_at: string;
}

export interface MessageDTO {
  id: string;
  task_id: string;
  agent_id: string | null;
  sender_type: 'user' | 'agent' | 'system' | 'handoff';
  content: string;
  tokens_used: number;
  created_at: string;
}

export interface LaneStats {
  api: { active: number; limit: number };
  cpu: { active: number; limit: number };
  gpu: { active: number; limit: number };
}

export interface CompanyProfileDTO {
  office_name: string;
  company_context: string;
}

export interface TelegramConfigDTO {
  chat_id: string;
  enabled: boolean;
  has_bot_token: boolean;
  bot_token_preview: string;
}

export interface WorkspaceFileDTO {
  path: string;
  size: number;
  updated_at: string;
  group: 'projects' | 'shared' | 'other';
}

export interface ProviderQuotaDTO {
  provider_id: string;
  updated_at: string;
  credits_remaining?: string;
  credits_limit?: string;
  credits_reset?: string;
  rate_remaining?: string;
  rate_limit?: string;
  rate_reset?: string;
  window_label?: string;
}

export interface CLIQuotaWindowDTO {
  used_percent: number;
  window_minutes: number;
  resets_at: number | null;
  disabled?: boolean;
}

export interface CLIQuotaDTO {
  cli: 'codex_cli' | 'agy_cli';
  id?: string;
  label: string;
  installed: boolean;
  plan_type?: string;
  primary?: CLIQuotaWindowDTO;
  secondary?: CLIQuotaWindowDTO;
  updated_at?: string;
}

export interface TokenStatsDTO {
  total_today: number;
  warn_count: number;
  exceeded_count: number;
  provider_quotas?: Record<string, ProviderQuotaDTO>;
  cli_quotas?: CLIQuotaDTO[];
  by_agent: Array<{
    agent_id: string;
    name: string;
    provider_name: string;
    used: number;
    limit: number;
    pct: number;
    status: 'ok' | 'warn' | 'exceeded' | 'unlimited';
  }>;
  by_provider: Array<{
    provider_id: string;
    name: string;
    type: ProviderType;
    used: number;
  }>;
  by_mission: Array<{
    mission_id: string;
    code: string;
    title: string;
    color: string;
    used: number;
  }>;
}

export interface OfficeState {
  profile: CompanyProfileDTO;
  telegram?: TelegramConfigDTO;
  providers: ProviderDTO[];
  departments: DepartmentDTO[];
  agents: AgentDTO[];
  skills: SkillDTO[];
  missions: MissionDTO[];
  tasks: TaskDTO[];
  lanes: LaneStats;
  token_stats: TokenStatsDTO;
}
