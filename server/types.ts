export type ProviderType = 'gemini' | 'openai' | 'anthropic' | 'ollama' | 'codex_cli' | 'agy_cli';
export type ResourceLane = 'api' | 'cpu' | 'gpu';
export type ReasoningEffort = 'default' | 'low' | 'medium' | 'high';
export type AgentStatus = 'idle' | 'working' | 'waiting';
export type TaskStatus = 'queued' | 'in_progress' | 'review' | 'done' | 'failed';
export type MissionStatus = 'active' | 'done' | 'failed';
export type SenderType = 'user' | 'agent' | 'system' | 'handoff' | 'tool';

export interface Provider {
  id: string;
  type: ProviderType;
  name: string;
  base_url: string;
  api_key: string;
  default_model: string;
  enabled: number;
  created_at: string;
}

export interface Department {
  id: string;
  name: string;
  description: string;
  sort_order: number;
  created_at: string;
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  content: string;
  source_path: string;
  created_at: string;
}

export interface Agent {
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
  status: AgentStatus;
  is_orchestrator: number;
  created_at: string;
}

export interface TokenStats {
  total_today: number;
  warn_count: number;
  exceeded_count: number;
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

export interface Mission {
  id: string;
  code: string;
  title: string;
  description: string;
  color: string;
  status: MissionStatus;
  created_at: string;
}

export interface Task {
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

export interface Message {
  id: string;
  task_id: string;
  agent_id: string | null;
  sender_type: SenderType;
  content: string;
  tokens_used: number;
  created_at: string;
}

export interface LaneStats {
  api: { active: number; limit: number };
  cpu: { active: number; limit: number };
  gpu: { active: number; limit: number };
}

export interface OfficeEvent {
  type:
    | 'state_changed'
    | 'task_chunk'
    | 'task_status'
    | 'agent_status'
    | 'handoff'
    | 'tool_call'
    | 'lanes';
  payload: Record<string, unknown>;
  ts: string;
}
