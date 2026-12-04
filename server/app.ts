import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { serveStatic } from '@hono/node-server/serve-static';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { OfficeDB } from './db.js';
import { bus } from './events.js';
import { getCLIQuotas, getCLIQuotasFresh } from './cli-provider.js';
import { getProviderQuotas, listProviderModels, testProviderConnection } from './llm.js';
import type { OfficeRunner } from './runner.js';
import { discoverLocalSkills } from './skills-import.js';
import type { TelegramBridge } from './telegram.js';
import {
  deleteWorkspaceFile,
  listWorkspaceTree,
  readWorkspaceFile,
  safeWorkspacePath,
  writeWorkspaceFile,
} from './tools.js';
import type { Provider, ReasoningEffort, ResourceLane } from './types.js';

function maskProvider(p: Provider) {
  const key = p.api_key ?? '';
  return {
    ...p,
    api_key: '',
    has_api_key: key.trim().length > 0,
    api_key_preview: key.length > 8 ? `${key.slice(0, 4)}••••${key.slice(-4)}` : key ? '••••' : '',
  };
}

function maskTelegram(cfg: { bot_token: string; chat_id: string; enabled: boolean }) {
  const t = cfg.bot_token ?? '';
  return {
    chat_id: cfg.chat_id,
    enabled: cfg.enabled,
    has_bot_token: t.length > 0,
    bot_token_preview: t.length > 10 ? `${t.slice(0, 6)}••••${t.slice(-4)}` : t ? '••••' : '',
  };
}

export function createApp(db: OfficeDB, runner: OfficeRunner, telegram?: TelegramBridge) {
  const app = new Hono();

  // --- Full Snapshot ---
  app.get('/api/state', (c) => {
    return c.json({
      profile: db.getCompanyProfile(),
      telegram: maskTelegram(db.getTelegramConfig()),
      providers: db.listProviders().map(maskProvider),
      departments: db.listDepartments(),
      agents: db.listAgents(),
      skills: db.listSkills(),
      missions: db.listMissions(),
      tasks: db.listTasks(),
      lanes: runner.lanes.stats(),
      token_stats: { ...db.getTokenStatsToday('day'), provider_quotas: getProviderQuotas(), cli_quotas: getCLIQuotas() },
    });
  });

  app.get('/api/tokens', async (c) => {
    const raw = c.req.query('window');
    const win = raw === '5h' || raw === 'week' ? raw : 'day';
    const cli_quotas = await getCLIQuotasFresh();
    return c.json({ ...db.getTokenStatsToday(win), provider_quotas: getProviderQuotas(), cli_quotas });
  });

  // --- Company Profile ---
  app.put('/api/profile', async (c) => {
    const body = await c.req.json();
    db.setCompanyProfile({
      office_name: typeof body.office_name === 'string' ? body.office_name : undefined,
      company_context: typeof body.company_context === 'string' ? body.company_context : undefined,
    });
    bus.emit('state_changed', { reason: 'profile_updated' });
    return c.json(db.getCompanyProfile());
  });

  // --- Telegram Channel Config ---
  app.put('/api/telegram', async (c) => {
    const body = await c.req.json();
    const patch: { bot_token?: string; chat_id?: string; enabled?: boolean } = {};
    if (typeof body.bot_token === 'string' && body.bot_token.trim().length > 0) {
      patch.bot_token = body.bot_token.trim();
    }
    if (body.clear_bot_token === true) patch.bot_token = '';
    if (typeof body.chat_id === 'string') patch.chat_id = body.chat_id.trim();
    if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;

    db.setTelegramConfig(patch);
    telegram?.start();
    bus.emit('state_changed', { reason: 'telegram_updated' });
    return c.json(maskTelegram(db.getTelegramConfig()));
  });

  app.post('/api/telegram/test', async (c) => {
    if (!telegram) return c.json({ ok: false, message: 'Telegram bridge chưa khởi tạo.' }, 500);
    const res = await telegram.testAndDetect();
    return c.json(res);
  });

  // --- Workspace File Cabinet ---
  app.get('/api/workspace', (c) => {
    return c.json({ files: listWorkspaceTree() });
  });

  app.get('/api/workspace/file', (c) => {
    const relPath = c.req.query('path') ?? '';
    if (!relPath) return c.json({ error: 'Thiếu tham số path' }, 400);
    try {
      if (c.req.query('download') === '1') {
        const full = safeWorkspacePath(relPath);
        const buf = readFileSync(full);
        c.header('Content-Disposition', `attachment; filename="${basename(full)}"`);
        return c.body(buf);
      }
      return c.json(readWorkspaceFile(relPath));
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post('/api/workspace/file', async (c) => {
    const body = await c.req.json();
    if (!body.path?.trim()) return c.json({ error: 'Thiếu đường dẫn file' }, 400);
    try {
      const res = writeWorkspaceFile(String(body.path), String(body.content ?? ''));
      return c.json(res, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.delete('/api/workspace/file', (c) => {
    const relPath = c.req.query('path') ?? '';
    if (!relPath) return c.json({ error: 'Thiếu tham số path' }, 400);
    try {
      deleteWorkspaceFile(relPath);
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  // --- SSE Real-time Stream ---
  app.get('/api/events', (c) => {
    return streamSSE(c, async (stream) => {
      await stream.writeSSE({
        event: 'lanes',
        data: JSON.stringify({ lanes: runner.lanes.stats() }),
      });

      const unsub = bus.subscribe((ev) => {
        void stream.writeSSE({
          event: ev.type,
          data: JSON.stringify(ev.payload),
        });
      });

      const ping = setInterval(() => {
        void stream.writeSSE({ event: 'ping', data: '{}' });
      }, 20_000);

      await new Promise<void>((resolve) => {
        stream.onAbort(() => {
          clearInterval(ping);
          unsub();
          resolve();
        });
      });
    });
  });

  // --- Providers CRUD ---
  app.post('/api/providers', async (c) => {
    const body = await c.req.json();
    const isCli = body.type === 'codex_cli' || body.type === 'agy_cli';
    if (!body.name || !body.type || (!isCli && !body.default_model)) {
      return c.json({ error: 'Thiếu name, type hoặc default_model' }, 400);
    }
    const created = db.createProvider({
      type: body.type,
      name: String(body.name).trim(),
      base_url: String(body.base_url ?? '').trim(),
      api_key: String(body.api_key ?? '').trim(),
      default_model: String(body.default_model).trim(),
      enabled: body.enabled === false ? 0 : 1,
    });
    bus.emit('state_changed', { reason: 'provider_created' });
    return c.json(maskProvider(created), 201);
  });

  app.patch('/api/providers/:id', async (c) => {
    const id = c.req.param('id');
    const body = await c.req.json();
    const patch: Record<string, unknown> = {};
    if (body.type !== undefined) patch.type = body.type;
    if (body.name !== undefined) patch.name = String(body.name).trim();
    if (body.base_url !== undefined) patch.base_url = String(body.base_url).trim();
    if (body.default_model !== undefined) patch.default_model = String(body.default_model).trim();
    if (body.enabled !== undefined) patch.enabled = body.enabled ? 1 : 0;
    // Only overwrite api_key when user explicitly enters a new non-empty value
    if (typeof body.api_key === 'string' && body.api_key.trim().length > 0) {
      patch.api_key = body.api_key.trim();
    }
    if (body.clear_api_key === true) patch.api_key = '';

    const updated = db.updateProvider(id, patch);
    if (!updated) return c.json({ error: 'Provider không tồn tại' }, 404);
    bus.emit('state_changed', { reason: 'provider_updated' });
    return c.json(maskProvider(updated));
  });

  app.delete('/api/providers/:id', (c) => {
    const res = db.deleteProvider(c.req.param('id'));
    if (!res.ok) return c.json({ error: res.error }, 400);
    bus.emit('state_changed', { reason: 'provider_deleted' });
    return c.json({ ok: true });
  });

  app.post('/api/providers/models', async (c) => {
    const body = await c.req.json();
    const saved = body.provider_id ? db.getProvider(String(body.provider_id)) : undefined;
    const type = body.type || saved?.type;
    if (!type) return c.json({ error: 'Thiếu loại provider' }, 400);
    const base_url = body.base_url !== undefined ? String(body.base_url).trim() : (saved?.base_url ?? '');
    const api_key =
      typeof body.api_key === 'string' && body.api_key.trim().length > 0
        ? body.api_key.trim()
        : (saved?.api_key ?? '');
    try {
      const models = await listProviderModels({ type, base_url, api_key });
      return c.json({ models });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  app.post('/api/providers/:id/test', async (c) => {
    const prov = db.getProvider(c.req.param('id'));
    if (!prov) return c.json({ error: 'Provider không tồn tại' }, 404);
    const result = await testProviderConnection(prov);
    return c.json(result);
  });

  // --- Departments CRUD ---
  app.post('/api/departments', async (c) => {
    const body = await c.req.json();
    if (!body.name?.trim()) return c.json({ error: 'Thiếu tên phòng ban' }, 400);
    const created = db.createDepartment({
      name: String(body.name).trim(),
      description: String(body.description ?? '').trim(),
      sort_order: typeof body.sort_order === 'number' ? body.sort_order : undefined,
    });
    bus.emit('state_changed', { reason: 'department_created' });
    return c.json(created, 201);
  });

  app.patch('/api/departments/:id', async (c) => {
    const body = await c.req.json();
    const updated = db.updateDepartment(c.req.param('id'), {
      name: body.name !== undefined ? String(body.name).trim() : undefined,
      description: body.description !== undefined ? String(body.description).trim() : undefined,
      sort_order: typeof body.sort_order === 'number' ? body.sort_order : undefined,
    });
    if (!updated) return c.json({ error: 'Phòng ban không tồn tại' }, 404);
    bus.emit('state_changed', { reason: 'department_updated' });
    return c.json(updated);
  });

  app.delete('/api/departments/:id', (c) => {
    const res = db.deleteDepartment(c.req.param('id'));
    if (!res.ok) return c.json({ error: res.error }, 400);
    bus.emit('state_changed', { reason: 'department_deleted' });
    return c.json({ ok: true });
  });

  // --- Agents CRUD ---
  app.post('/api/agents', async (c) => {
    const body = await c.req.json();
    if (!body.name?.trim()) return c.json({ error: 'Thiếu tên nhân sự/agent' }, 400);
    const created = db.createAgent({
      department_id: body.department_id || null,
      name: String(body.name).trim(),
      role: String(body.role ?? '').trim(),
      system_prompt: String(body.system_prompt ?? '').trim(),
      provider_id: body.provider_id || null,
      model: String(body.model ?? '').trim(),
      reasoning_effort: (['default', 'low', 'medium', 'high'].includes(body.reasoning_effort)
        ? body.reasoning_effort
        : 'default') as ReasoningEffort,
      default_lane: (['api', 'cpu', 'gpu'].includes(body.default_lane) ? body.default_lane : 'api') as ResourceLane,
      tools_json: Array.isArray(body.tools) ? JSON.stringify(body.tools) : String(body.tools_json ?? '[]'),
      skills_json: Array.isArray(body.skills) ? JSON.stringify(body.skills) : String(body.skills_json ?? '[]'),
      daily_token_limit: Number(body.daily_token_limit ?? 0) || 0,
      fallback_provider_id: body.fallback_provider_id || null,
      is_orchestrator: 0,
    });
    bus.emit('state_changed', { reason: 'agent_created' });
    return c.json(created, 201);
  });

  app.patch('/api/agents/:id', async (c) => {
    const body = await c.req.json();
    const patch: Record<string, unknown> = {};
    if (body.department_id !== undefined) patch.department_id = body.department_id || null;
    if (body.name !== undefined) patch.name = String(body.name).trim();
    if (body.role !== undefined) patch.role = String(body.role).trim();
    if (body.system_prompt !== undefined) patch.system_prompt = String(body.system_prompt).trim();
    if (body.provider_id !== undefined) patch.provider_id = body.provider_id || null;
    if (body.model !== undefined) patch.model = String(body.model).trim();
    if (['default', 'low', 'medium', 'high'].includes(body.reasoning_effort)) {
      patch.reasoning_effort = body.reasoning_effort;
    }
    if (['api', 'cpu', 'gpu'].includes(body.default_lane)) patch.default_lane = body.default_lane;
    if (Array.isArray(body.tools)) patch.tools_json = JSON.stringify(body.tools);
    else if (typeof body.tools_json === 'string') patch.tools_json = body.tools_json;
    if (Array.isArray(body.skills)) patch.skills_json = JSON.stringify(body.skills);
    else if (typeof body.skills_json === 'string') patch.skills_json = body.skills_json;
    if (body.daily_token_limit !== undefined) patch.daily_token_limit = Math.max(0, Number(body.daily_token_limit) || 0);
    if (body.fallback_provider_id !== undefined) patch.fallback_provider_id = body.fallback_provider_id || null;

    const updated = db.updateAgent(c.req.param('id'), patch);
    if (!updated) return c.json({ error: 'Agent không tồn tại' }, 404);
    bus.emit('state_changed', { reason: 'agent_updated' });
    return c.json(updated);
  });

  app.delete('/api/agents/:id', (c) => {
    const res = db.deleteAgent(c.req.param('id'));
    if (!res.ok) return c.json({ error: res.error }, 400);
    bus.emit('state_changed', { reason: 'agent_deleted' });
    return c.json({ ok: true });
  });

  // --- Skills CRUD & Local Import ---
  app.post('/api/skills', async (c) => {
    const body = await c.req.json();
    if (!body.name?.trim() || !body.content?.trim()) {
      return c.json({ error: 'Thiếu tên skill hoặc nội dung hướng dẫn' }, 400);
    }
    const created = db.createSkill({
      name: String(body.name).trim(),
      description: String(body.description ?? '').trim(),
      content: String(body.content).trim(),
      source_path: String(body.source_path ?? '').trim(),
    });
    bus.emit('state_changed', { reason: 'skill_created' });
    return c.json(created, 201);
  });

  app.patch('/api/skills/:id', async (c) => {
    const body = await c.req.json();
    const updated = db.updateSkill(c.req.param('id'), {
      name: body.name !== undefined ? String(body.name).trim() : undefined,
      description: body.description !== undefined ? String(body.description).trim() : undefined,
      content: body.content !== undefined ? String(body.content).trim() : undefined,
    });
    if (!updated) return c.json({ error: 'Skill không tồn tại' }, 404);
    bus.emit('state_changed', { reason: 'skill_updated' });
    return c.json(updated);
  });

  app.delete('/api/skills/:id', (c) => {
    db.deleteSkill(c.req.param('id'));
    bus.emit('state_changed', { reason: 'skill_deleted' });
    return c.json({ ok: true });
  });

  app.post('/api/skills/import-local', (c) => {
    const found = discoverLocalSkills();
    const existing = db.listSkills();
    const existingNames = new Set(existing.map((s) => s.name.toLowerCase()));
    let imported = 0;
    for (const sk of found) {
      if (existingNames.has(sk.name.toLowerCase())) continue;
      db.createSkill(sk);
      existingNames.add(sk.name.toLowerCase());
      imported += 1;
    }
    if (imported > 0) bus.emit('state_changed', { reason: 'skills_imported' });
    return c.json({ imported, skipped: found.length - imported, total: found.length });
  });

  // --- Missions ---
  app.post('/api/missions', async (c) => {
    const body = await c.req.json();
    if (!body.title?.trim()) return c.json({ error: 'Thiếu tiêu đề dự án' }, 400);
    const result = await runner.orchestrateMission({
      title: String(body.title).trim(),
      description: String(body.description ?? '').trim(),
      departmentIds: Array.isArray(body.departmentIds) ? body.departmentIds : undefined,
      requiresApprovalOnFinal: body.requiresApprovalOnFinal !== false,
    });
    return c.json(result, 201);
  });

  app.patch('/api/missions/:id', async (c) => {
    const body = await c.req.json();
    const patch: Record<string, unknown> = {};
    if (body.title !== undefined) {
      const title = String(body.title).trim();
      if (!title) return c.json({ error: 'Tiêu đề dự án không được trống' }, 400);
      patch.title = title;
    }
    if (body.description !== undefined) patch.description = String(body.description).trim();
    if (['active', 'done', 'failed'].includes(body.status)) patch.status = body.status;

    const updated = db.updateMission(c.req.param('id'), patch);
    if (!updated) return c.json({ error: 'Dự án không tồn tại' }, 404);
    bus.emit('state_changed', { reason: 'mission_updated' });
    return c.json(updated);
  });

  app.get('/api/missions/:id/export', (c) => {
    const mission = db.getMission(c.req.param('id'));
    if (!mission) return c.json({ error: 'Dự án không tồn tại' }, 404);
    const tasks = db.listTasks(mission.id);
    const lines: string[] = [
      `# ${mission.code}: ${mission.title}`,
      '',
      `- **Trạng thái**: ${mission.status}`,
      `- **Ngày tạo**: ${mission.created_at}`,
      mission.description ? `- **Mô tả**: ${mission.description}` : '',
      '',
      '---',
      '',
    ];
    for (const t of tasks) {
      const ag = t.assigned_agent_id ? db.getAgent(t.assigned_agent_id) : undefined;
      lines.push(`## Đợt ${t.stage} · ${t.title}`);
      lines.push(`*Phụ trách: ${ag?.name ?? 'Agent'} · Trạng thái: ${t.status}*`);
      lines.push('');
      lines.push(t.result_md || '*(Chưa có kết quả)*');
      lines.push('');
      lines.push('---');
      lines.push('');
    }
    const md = lines.filter((l) => l !== undefined).join('\n');
    c.header('Content-Type', 'text/markdown; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="${mission.code}.md"`);
    return c.body(md);
  });

  app.delete('/api/missions/:id', (c) => {
    db.deleteMission(c.req.param('id'));
    bus.emit('state_changed', { reason: 'mission_deleted' });
    return c.json({ ok: true });
  });

  // --- Tasks ---
  app.get('/api/tasks/:id/messages', (c) => {
    return c.json(db.listMessages(c.req.param('id')));
  });

  app.post('/api/tasks/:id/approve', (c) => {
    const id = c.req.param('id');
    const task = db.getTask(id);
    if (!task) return c.json({ error: 'Task không tồn tại' }, 404);
    db.updateTask(id, { status: 'done' });
    if (task.assigned_agent_id) db.updateAgent(task.assigned_agent_id, { status: 'idle' });
    db.addMessage({ task_id: id, sender_type: 'user', content: 'Đã duyệt hoàn thành.' });
    db.syncMissionStatus(task.mission_id);
    bus.emit('state_changed', { reason: 'task_approved' });
    runner.tick();
    return c.json({ ok: true });
  });

  app.post('/api/tasks/:id/revise', async (c) => {
    const id = c.req.param('id');
    const body = await c.req.json();
    const feedback = String(body.feedback ?? '').trim();
    const task = db.getTask(id);
    if (!task) return c.json({ error: 'Task không tồn tại' }, 404);
    if (feedback) {
      db.addMessage({ task_id: id, sender_type: 'user', content: `Yêu cầu chỉnh sửa: ${feedback}` });
    }
    db.updateTask(id, { status: 'queued', error: '' });
    db.syncMissionStatus(task.mission_id);
    bus.emit('state_changed', { reason: 'task_revised' });
    runner.tick();
    return c.json({ ok: true });
  });

  app.post('/api/tasks/:id/override-budget', (c) => {
    const id = c.req.param('id');
    const task = db.getTask(id);
    if (!task) return c.json({ error: 'Task không tồn tại' }, 404);
    runner.bypassBudgetAndRun(id);
    return c.json({ ok: true });
  });

  app.post('/api/tasks/:id/retry', (c) => {
    const id = c.req.param('id');
    const task = db.getTask(id);
    if (!task) return c.json({ error: 'Task không tồn tại' }, 404);
    db.updateTask(id, { status: 'queued', error: '' });
    db.syncMissionStatus(task.mission_id);
    bus.emit('state_changed', { reason: 'task_retried' });
    runner.tick();
    return c.json({ ok: true });
  });

  // --- Serve built frontend in production ---
  const distDir = join(process.cwd(), 'dist', 'web');
  if (existsSync(distDir)) {
    app.use('/*', serveStatic({ root: './dist/web' }));
    app.get('*', serveStatic({ path: './dist/web/index.html' }));
  }

  return app;
}
