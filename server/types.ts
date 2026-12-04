export type ProviderType = 'gemini' | 'openai' | 'anthropic' | 'ollama';
export type ResourceLane = 'api' | 'cpu' | 'gpu';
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
  default_lane: ResourceLane;
  tools_json: string;
  skills_json: string;
  status: AgentStatus;
  is_orchestrator: number;
  created_at: string;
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
    | 'lanes';
  payload: Record<string, unknown>;
  ts: string;
}
