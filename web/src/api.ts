import type { MessageDTO, OfficeState } from './types';

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  getState: () => req<OfficeState>('/api/state'),
  getMessages: (taskId: string) => req<MessageDTO[]>(`/api/tasks/${taskId}/messages`),

  createMission: (body: { title: string; description?: string; departmentIds?: string[]; requiresApprovalOnFinal?: boolean }) =>
    req('/api/missions', { method: 'POST', body: JSON.stringify(body) }),
  updateMission: (id: string, body: { title?: string; description?: string; status?: 'active' | 'done' | 'failed' }) =>
    req(`/api/missions/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteMission: (id: string) => req(`/api/missions/${id}`, { method: 'DELETE' }),

  approveTask: (id: string) => req(`/api/tasks/${id}/approve`, { method: 'POST' }),
  reviseTask: (id: string, feedback: string) =>
    req(`/api/tasks/${id}/revise`, { method: 'POST', body: JSON.stringify({ feedback }) }),
  retryTask: (id: string) => req(`/api/tasks/${id}/retry`, { method: 'POST' }),

  createProvider: (body: Record<string, unknown>) =>
    req('/api/providers', { method: 'POST', body: JSON.stringify(body) }),
  updateProvider: (id: string, body: Record<string, unknown>) =>
    req(`/api/providers/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteProvider: (id: string) => req(`/api/providers/${id}`, { method: 'DELETE' }),
  testProvider: (id: string) => req<{ ok: boolean; message: string }>(`/api/providers/${id}/test`, { method: 'POST' }),
  fetchProviderModels: (body: { provider_id?: string | null; type?: string; base_url?: string; api_key?: string }) =>
    req<{ models: string[] }>('/api/providers/models', { method: 'POST', body: JSON.stringify(body) }),

  createDepartment: (body: { name: string; description?: string }) =>
    req('/api/departments', { method: 'POST', body: JSON.stringify(body) }),
  updateDepartment: (id: string, body: { name?: string; description?: string }) =>
    req(`/api/departments/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteDepartment: (id: string) => req(`/api/departments/${id}`, { method: 'DELETE' }),

  createAgent: (body: Record<string, unknown>) =>
    req('/api/agents', { method: 'POST', body: JSON.stringify(body) }),
  updateAgent: (id: string, body: Record<string, unknown>) =>
    req(`/api/agents/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteAgent: (id: string) => req(`/api/agents/${id}`, { method: 'DELETE' }),

  createSkill: (body: { name: string; description?: string; content: string }) =>
    req('/api/skills', { method: 'POST', body: JSON.stringify(body) }),
  updateSkill: (id: string, body: { name?: string; description?: string; content?: string }) =>
    req(`/api/skills/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteSkill: (id: string) => req(`/api/skills/${id}`, { method: 'DELETE' }),
  importLocalSkills: () =>
    req<{ imported: number; skipped: number; total: number }>('/api/skills/import-local', { method: 'POST' }),
};
