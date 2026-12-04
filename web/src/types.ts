export type ProviderType = 'gemini' | 'openai' | 'anthropic' | 'ollama';
export type ResourceLane = 'api' | 'cpu' | 'gpu';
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
  default_lane: ResourceLane;
  tools_json: string;
  skills_json: string;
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

export interface OfficeState {
  providers: ProviderDTO[];
  departments: DepartmentDTO[];
  agents: AgentDTO[];
  skills: SkillDTO[];
  missions: MissionDTO[];
  tasks: TaskDTO[];
  lanes: LaneStats;
}
