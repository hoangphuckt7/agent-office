import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  Agent,
  Department,
  Message,
  Mission,
  Provider,
  ReasoningEffort,
  ResourceLane,
  Skill,
  Task,
  TaskStatus,
  TokenStats,
} from './types.js';

export function createDatabase(dbPath: string) {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS providers (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK(type IN ('gemini','openai','anthropic','ollama','codex_cli','agy_cli')),
      name TEXT NOT NULL,
      base_url TEXT NOT NULL DEFAULT '',
      api_key TEXT NOT NULL DEFAULT '',
      default_model TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS departments (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      department_id TEXT REFERENCES departments(id) ON DELETE RESTRICT,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT '',
      system_prompt TEXT NOT NULL DEFAULT '',
      provider_id TEXT REFERENCES providers(id) ON DELETE RESTRICT,
      model TEXT NOT NULL DEFAULT '',
      reasoning_effort TEXT NOT NULL DEFAULT 'default' CHECK(reasoning_effort IN ('default','low','medium','high')),
      default_lane TEXT NOT NULL DEFAULT 'api' CHECK(default_lane IN ('api','cpu','gpu')),
      tools_json TEXT NOT NULL DEFAULT '[]',
      skills_json TEXT NOT NULL DEFAULT '[]',
      daily_token_limit INTEGER NOT NULL DEFAULT 0,
      fallback_provider_id TEXT REFERENCES providers(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'idle' CHECK(status IN ('idle','working','waiting')),
      is_orchestrator INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS missions (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '#3b82f6',
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','done','failed')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE CASCADE,
      department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
      assigned_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
      stage INTEGER NOT NULL DEFAULT 1,
      depends_on_json TEXT NOT NULL DEFAULT '[]',
      resource_lane TEXT NOT NULL DEFAULT 'api' CHECK(resource_lane IN ('api','cpu','gpu')),
      priority INTEGER NOT NULL DEFAULT 0,
      title TEXT NOT NULL,
      delegated_prompt TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','in_progress','review','done','failed')),
      requires_approval INTEGER NOT NULL DEFAULT 0,
      result_md TEXT NOT NULL DEFAULT '',
      error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
      sender_type TEXT NOT NULL CHECK(sender_type IN ('user','agent','system','handoff','tool')),
      content TEXT NOT NULL,
      tokens_used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS skills (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      source_path TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_tasks_queue ON tasks(status, resource_lane, priority DESC, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_tasks_mission ON tasks(mission_id, stage);
    CREATE INDEX IF NOT EXISTS idx_messages_task ON messages(task_id, created_at ASC);
  `);

  migrateSchema(db);
  seedDefaults(db);
  recoverAfterRestart(db);

  return {
    raw: db,
    close: () => db.close(),

    // --- Providers ---
    listProviders: (): Provider[] =>
      db.prepare('SELECT * FROM providers ORDER BY created_at ASC').all() as unknown as Provider[],
    getProvider: (id: string): Provider | undefined =>
      db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as unknown as Provider | undefined,
    createProvider: (p: Omit<Provider, 'id' | 'created_at'>): Provider => {
      const id = 'prov_' + randomUUID().slice(0, 8);
      const created_at = new Date().toISOString();
      db.prepare(
        `INSERT INTO providers (id, type, name, base_url, api_key, default_model, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, p.type, p.name, p.base_url, p.api_key, p.default_model, p.enabled ? 1 : 0, created_at);
      return { id, ...p, enabled: p.enabled ? 1 : 0, created_at };
    },
    updateProvider: (id: string, patch: Partial<Omit<Provider, 'id' | 'created_at'>>): Provider | undefined => {
      const cur = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as unknown as Provider | undefined;
      if (!cur) return undefined;
      const next = { ...cur, ...patch };
      db.prepare(
        `UPDATE providers SET type = ?, name = ?, base_url = ?, api_key = ?, default_model = ?, enabled = ? WHERE id = ?`
      ).run(next.type, next.name, next.base_url, next.api_key, next.default_model, next.enabled ? 1 : 0, id);
      return next;
    },
    deleteProvider: (id: string): { ok: boolean; error?: string } => {
      const used = db.prepare('SELECT COUNT(*) as c FROM agents WHERE provider_id = ?').get(id) as { c: number };
      if (used.c > 0) return { ok: false, error: `Provider đang được ${used.c} agent sử dụng. Hãy đổi provider của agent trước.` };
      db.prepare('DELETE FROM providers WHERE id = ?').run(id);
      return { ok: true };
    },

    // --- Departments ---
    listDepartments: (): Department[] =>
      db.prepare('SELECT * FROM departments ORDER BY sort_order ASC, created_at ASC').all() as unknown as Department[],
    createDepartment: (d: { name: string; description?: string; sort_order?: number }): Department => {
      const id = 'dept_' + randomUUID().slice(0, 8);
      const created_at = new Date().toISOString();
      const sort_order = d.sort_order ?? 10;
      db.prepare(
        `INSERT INTO departments (id, name, description, sort_order, created_at) VALUES (?, ?, ?, ?, ?)`
      ).run(id, d.name, d.description ?? '', sort_order, created_at);
      return { id, name: d.name, description: d.description ?? '', sort_order, created_at };
    },
    updateDepartment: (id: string, patch: Partial<Pick<Department, 'name' | 'description' | 'sort_order'>>): Department | undefined => {
      const cur = db.prepare('SELECT * FROM departments WHERE id = ?').get(id) as unknown as Department | undefined;
      if (!cur) return undefined;
      const next = { ...cur, ...patch };
      db.prepare('UPDATE departments SET name = ?, description = ?, sort_order = ? WHERE id = ?')
        .run(next.name, next.description, next.sort_order, id);
      return next;
    },
    deleteDepartment: (id: string): { ok: boolean; error?: string } => {
      const used = db.prepare('SELECT COUNT(*) as c FROM agents WHERE department_id = ?').get(id) as { c: number };
      if (used.c > 0) return { ok: false, error: `Phòng ban vẫn còn ${used.c} vị trí/agent. Hãy chuyển hoặc xóa agent trước.` };
      db.prepare('DELETE FROM departments WHERE id = ?').run(id);
      return { ok: true };
    },

    // --- Agents ---
    listAgents: (): Agent[] =>
      db.prepare('SELECT * FROM agents ORDER BY is_orchestrator DESC, created_at ASC').all() as unknown as Agent[],
    getAgent: (id: string): Agent | undefined =>
      db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as unknown as Agent | undefined,
    getOrchestrator: (): Agent | undefined =>
      db.prepare('SELECT * FROM agents WHERE is_orchestrator = 1 LIMIT 1').get() as unknown as Agent | undefined,
    createAgent: (
      a: Omit<
        Agent,
        | 'id'
        | 'status'
        | 'created_at'
        | 'tools_json'
        | 'skills_json'
        | 'daily_token_limit'
        | 'fallback_provider_id'
        | 'reasoning_effort'
      > & {
        tools_json?: string;
        skills_json?: string;
        daily_token_limit?: number;
        fallback_provider_id?: string | null;
        reasoning_effort?: ReasoningEffort;
      }
    ): Agent => {
      const id = 'ag_' + randomUUID().slice(0, 8);
      const created_at = new Date().toISOString();
      const tools_json = a.tools_json ?? '[]';
      const skills_json = a.skills_json ?? '[]';
      const daily_token_limit = Math.max(0, Number(a.daily_token_limit ?? 0));
      const fallback_provider_id = a.fallback_provider_id ?? null;
      const reasoning_effort: ReasoningEffort = a.reasoning_effort ?? 'default';
      db.prepare(
        `INSERT INTO agents (id, department_id, name, role, system_prompt, provider_id, model, reasoning_effort, default_lane, tools_json, skills_json, daily_token_limit, fallback_provider_id, status, is_orchestrator, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', ?, ?)`
      ).run(
        id,
        a.department_id,
        a.name,
        a.role,
        a.system_prompt,
        a.provider_id,
        a.model,
        reasoning_effort,
        a.default_lane,
        tools_json,
        skills_json,
        daily_token_limit,
        fallback_provider_id,
        a.is_orchestrator ? 1 : 0,
        created_at
      );
      return {
        id,
        ...a,
        reasoning_effort,
        tools_json,
        skills_json,
        daily_token_limit,
        fallback_provider_id,
        status: 'idle',
        is_orchestrator: a.is_orchestrator ? 1 : 0,
        created_at,
      };
    },
    updateAgent: (id: string, patch: Partial<Omit<Agent, 'id' | 'created_at'>>): Agent | undefined => {
      const cur = db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as unknown as Agent | undefined;
      if (!cur) return undefined;
      const next = { ...cur, ...patch };
      db.prepare(
        `UPDATE agents SET department_id = ?, name = ?, role = ?, system_prompt = ?, provider_id = ?, model = ?, reasoning_effort = ?, default_lane = ?, tools_json = ?, skills_json = ?, daily_token_limit = ?, fallback_provider_id = ?, status = ?, is_orchestrator = ? WHERE id = ?`
      ).run(
        next.department_id,
        next.name,
        next.role,
        next.system_prompt,
        next.provider_id,
        next.model,
        next.reasoning_effort ?? 'default',
        next.default_lane,
        next.tools_json ?? '[]',
        next.skills_json ?? '[]',
        Math.max(0, Number(next.daily_token_limit ?? 0)),
        next.fallback_provider_id ?? null,
        next.status,
        next.is_orchestrator ? 1 : 0,
        id
      );
      return next;
    },
    deleteAgent: (id: string): { ok: boolean; error?: string } => {
      const cur = db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as unknown as Agent | undefined;
      if (!cur) return { ok: false, error: 'Agent không tồn tại' };
      if (cur.is_orchestrator) return { ok: false, error: 'Không thể xóa Điều phối trưởng.' };
      db.prepare('DELETE FROM agents WHERE id = ?').run(id);
      return { ok: true };
    },

    // --- Skills ---
    listSkills: (): Skill[] =>
      db.prepare('SELECT * FROM skills ORDER BY name ASC').all() as unknown as Skill[],
    getSkill: (id: string): Skill | undefined =>
      db.prepare('SELECT * FROM skills WHERE id = ?').get(id) as unknown as Skill | undefined,
    createSkill: (s: { name: string; description?: string; content: string; source_path?: string }): Skill => {
      const id = 'skl_' + randomUUID().slice(0, 8);
      const created_at = new Date().toISOString();
      db.prepare(
        `INSERT INTO skills (id, name, description, content, source_path, created_at) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(id, s.name, s.description ?? '', s.content, s.source_path ?? '', created_at);
      return { id, name: s.name, description: s.description ?? '', content: s.content, source_path: s.source_path ?? '', created_at };
    },
    updateSkill: (
      id: string,
      patch: Partial<Pick<Skill, 'name' | 'description' | 'content'>>
    ): Skill | undefined => {
      const cur = db.prepare('SELECT * FROM skills WHERE id = ?').get(id) as unknown as Skill | undefined;
      if (!cur) return undefined;
      const next = { ...cur, ...patch };
      db.prepare('UPDATE skills SET name = ?, description = ?, content = ? WHERE id = ?').run(
        next.name,
        next.description,
        next.content,
        id
      );
      return next;
    },
    deleteSkill: (id: string) => {
      // Remove skill reference from any agents holding it
      const agents = db.prepare('SELECT id, skills_json FROM agents').all() as Array<{ id: string; skills_json: string }>;
      for (const a of agents) {
        try {
          const arr = JSON.parse(a.skills_json || '[]') as string[];
          if (arr.includes(id)) {
            db.prepare('UPDATE agents SET skills_json = ? WHERE id = ?').run(
              JSON.stringify(arr.filter((x) => x !== id)),
              a.id
            );
          }
        } catch {
          // ignore malformed
        }
      }
      db.prepare('DELETE FROM skills WHERE id = ?').run(id);
    },

    // --- Company Profile (Settings) ---
    getCompanyProfile: (): { office_name: string; company_context: string } => {
      const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
      const map = new Map(rows.map((r) => [r.key, r.value]));
      return {
        office_name: map.get('office_name') ?? 'Văn phòng Trợ lý Agent',
        company_context: map.get('company_context') ?? '',
      };
    },
    setCompanyProfile: (p: { office_name?: string; company_context?: string }) => {
      const upsert = db.prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      );
      if (p.office_name !== undefined) upsert.run('office_name', p.office_name.trim() || 'Văn phòng Trợ lý Agent');
      if (p.company_context !== undefined) upsert.run('company_context', p.company_context.trim());
    },

    // --- Telegram Channel Settings ---
    getTelegramConfig: (): { bot_token: string; chat_id: string; enabled: boolean } => {
      const rows = db
        .prepare("SELECT key, value FROM settings WHERE key IN ('telegram_bot_token','telegram_chat_id','telegram_enabled')")
        .all() as Array<{ key: string; value: string }>;
      const map = new Map(rows.map((r) => [r.key, r.value]));
      return {
        bot_token: map.get('telegram_bot_token') ?? '',
        chat_id: map.get('telegram_chat_id') ?? '',
        enabled: map.get('telegram_enabled') === '1',
      };
    },
    setTelegramConfig: (cfg: { bot_token?: string; chat_id?: string; enabled?: boolean }) => {
      const upsert = db.prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      );
      if (cfg.bot_token !== undefined) upsert.run('telegram_bot_token', cfg.bot_token.trim());
      if (cfg.chat_id !== undefined) upsert.run('telegram_chat_id', cfg.chat_id.trim());
      if (cfg.enabled !== undefined) upsert.run('telegram_enabled', cfg.enabled ? '1' : '0');
    },

    // --- Missions ---
    listMissions: (): Mission[] =>
      db.prepare('SELECT * FROM missions ORDER BY created_at DESC').all() as unknown as Mission[],
    getMission: (id: string): Mission | undefined =>
      db.prepare('SELECT * FROM missions WHERE id = ?').get(id) as unknown as Mission | undefined,
    createMission: (m: { title: string; description?: string }): Mission => {
      const id = 'mis_' + randomUUID().slice(0, 8);
      const maxRow = db
        .prepare("SELECT COALESCE(MAX(CAST(SUBSTR(code, 4) AS INTEGER)), 0) as m FROM missions WHERE code LIKE 'DA-%'")
        .get() as { m: number };
      const num = Number(maxRow?.m ?? 0) + 1;
      const code = `DA-${String(num).padStart(2, '0')}`;
      const palette = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#06b6d4'];
      const color = palette[(num - 1) % palette.length];
      const created_at = new Date().toISOString();
      db.prepare(
        `INSERT INTO missions (id, code, title, description, color, status, created_at) VALUES (?, ?, ?, ?, ?, 'active', ?)`
      ).run(id, code, m.title, m.description ?? '', color, created_at);
      return { id, code, title: m.title, description: m.description ?? '', color, status: 'active', created_at };
    },
    updateMission: (
      id: string,
      patch: Partial<Pick<Mission, 'title' | 'description' | 'status'>>
    ): Mission | undefined => {
      const cur = db.prepare('SELECT * FROM missions WHERE id = ?').get(id) as unknown as Mission | undefined;
      if (!cur) return undefined;
      const next = { ...cur, ...patch };
      db.prepare('UPDATE missions SET title = ?, description = ?, status = ? WHERE id = ?').run(
        next.title,
        next.description,
        next.status,
        id
      );
      return next;
    },
    updateMissionStatus: (id: string, status: Mission['status']) => {
      db.prepare('UPDATE missions SET status = ? WHERE id = ?').run(status, id);
    },
    deleteMission: (id: string) => {
      db.prepare('DELETE FROM missions WHERE id = ?').run(id);
    },

    // --- Tasks ---
    listTasks: (missionId?: string): Task[] => {
      if (missionId) {
        return db
          .prepare('SELECT * FROM tasks WHERE mission_id = ? ORDER BY stage ASC, created_at ASC')
          .all(missionId) as unknown as Task[];
      }
      return db
        .prepare('SELECT * FROM tasks ORDER BY created_at DESC')
        .all() as unknown as Task[];
    },
    getTask: (id: string): Task | undefined =>
      db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as Task | undefined,
    createTask: (t: {
      mission_id: string;
      department_id: string | null;
      assigned_agent_id: string | null;
      stage?: number;
      depends_on?: string[];
      resource_lane?: ResourceLane;
      priority?: number;
      title: string;
      delegated_prompt: string;
      requires_approval?: boolean;
    }): Task => {
      const id = 'tsk_' + randomUUID().slice(0, 8);
      const now = new Date().toISOString();
      const depends_on_json = JSON.stringify(t.depends_on ?? []);
      const lane: ResourceLane = t.resource_lane ?? 'api';
      const stage = t.stage ?? 1;
      const priority = t.priority ?? 0;
      const requires_approval = t.requires_approval ? 1 : 0;
      db.prepare(
        `INSERT INTO tasks (id, mission_id, department_id, assigned_agent_id, stage, depends_on_json, resource_lane, priority, title, delegated_prompt, status, requires_approval, result_md, error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, '', '', ?, ?)`
      ).run(
        id,
        t.mission_id,
        t.department_id,
        t.assigned_agent_id,
        stage,
        depends_on_json,
        lane,
        priority,
        t.title,
        t.delegated_prompt,
        requires_approval,
        now,
        now
      );
      return db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as Task;
    },
    updateTask: (
      id: string,
      patch: Partial<Pick<Task, 'status' | 'result_md' | 'error' | 'delegated_prompt' | 'assigned_agent_id' | 'resource_lane' | 'priority'>>
    ): Task | undefined => {
      const cur = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as unknown as Task | undefined;
      if (!cur) return undefined;
      const next = { ...cur, ...patch, updated_at: new Date().toISOString() };
      db.prepare(
        `UPDATE tasks SET status = ?, result_md = ?, error = ?, delegated_prompt = ?, assigned_agent_id = ?, resource_lane = ?, priority = ?, updated_at = ? WHERE id = ?`
      ).run(
        next.status,
        next.result_md,
        next.error,
        next.delegated_prompt,
        next.assigned_agent_id,
        next.resource_lane,
        next.priority,
        next.updated_at,
        id
      );
      return next;
    },
    listQueuedTasks: (): Task[] =>
      db
        .prepare("SELECT * FROM tasks WHERE status = 'queued' ORDER BY priority DESC, stage ASC, created_at ASC")
        .all() as unknown as Task[],

    // --- Messages ---
    listMessages: (taskId: string): Message[] =>
      db.prepare('SELECT * FROM messages WHERE task_id = ? ORDER BY created_at ASC').all(taskId) as unknown as Message[],
    addMessage: (m: {
      task_id: string;
      agent_id?: string | null;
      sender_type: Message['sender_type'];
      content: string;
      tokens_used?: number;
    }): Message => {
      const id = 'msg_' + randomUUID().slice(0, 8);
      const created_at = new Date().toISOString();
      db.prepare(
        `INSERT INTO messages (id, task_id, agent_id, sender_type, content, tokens_used, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(id, m.task_id, m.agent_id ?? null, m.sender_type, m.content, m.tokens_used ?? 0, created_at);
      return {
        id,
        task_id: m.task_id,
        agent_id: m.agent_id ?? null,
        sender_type: m.sender_type,
        content: m.content,
        tokens_used: m.tokens_used ?? 0,
        created_at,
      };
    },

    // --- Token Usage Stats (Today) ---
    getAgentTokensToday: (agentId: string): number => {
      const todayPrefix = new Date().toISOString().slice(0, 10) + '%';
      const row = db
        .prepare('SELECT COALESCE(SUM(tokens_used), 0) as total FROM messages WHERE agent_id = ? AND created_at LIKE ?')
        .get(agentId, todayPrefix) as { total: number };
      return Number(row?.total ?? 0);
    },
    getTokenStatsToday: (window: '5h' | 'day' | 'week' = 'day'): TokenStats => {
      const since =
        window === '5h'
          ? new Date(Date.now() - 5 * 3_600_000).toISOString()
          : window === 'week'
            ? new Date(Date.now() - 7 * 86_400_000).toISOString()
            : new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z';
      const agents = db.prepare('SELECT * FROM agents ORDER BY is_orchestrator DESC, created_at ASC').all() as unknown as Agent[];
      const providers = db.prepare('SELECT * FROM providers').all() as unknown as Provider[];
      const provMap = new Map(providers.map((p) => [p.id, p]));

      const agentRows = db
        .prepare(
          'SELECT agent_id, COALESCE(SUM(tokens_used), 0) as used FROM messages WHERE created_at >= ? AND agent_id IS NOT NULL GROUP BY agent_id'
        )
        .all(since) as Array<{ agent_id: string; used: number }>;
      const usedByAgent = new Map(agentRows.map((r) => [r.agent_id, Number(r.used)]));

      let total_today = 0;
      let warn_count = 0;
      let exceeded_count = 0;
      const byProvAcc = new Map<string, { provider_id: string; name: string; type: Provider['type']; used: number }>();

      const by_agent = agents.map((a) => {
        const used = usedByAgent.get(a.id) ?? 0;
        total_today += used;
        const limit = Number(a.daily_token_limit ?? 0);
        const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
        const status: TokenStats['by_agent'][number]['status'] =
          limit <= 0 ? 'unlimited' : used >= limit ? 'exceeded' : pct >= 80 ? 'warn' : 'ok';
        if (status === 'warn') warn_count += 1;
        if (status === 'exceeded') exceeded_count += 1;

        const prov = a.provider_id ? provMap.get(a.provider_id) : undefined;
        if (prov && used > 0) {
          const cur = byProvAcc.get(prov.id) ?? { provider_id: prov.id, name: prov.name, type: prov.type, used: 0 };
          cur.used += used;
          byProvAcc.set(prov.id, cur);
        }

        return {
          agent_id: a.id,
          name: a.name,
          provider_name: prov?.name ?? 'Chưa gắn',
          used,
          limit,
          pct,
          status,
        };
      });

      // Sort: exceeded/warn first, then highest usage
      by_agent.sort((a, b) => {
        const rank = (s: string) => (s === 'exceeded' ? 3 : s === 'warn' ? 2 : s === 'ok' ? 1 : 0);
        return rank(b.status) - rank(a.status) || b.used - a.used;
      });

      const missionRows = db
        .prepare(
          `SELECT m.id as mission_id, m.code, m.title, m.color, COALESCE(SUM(msg.tokens_used), 0) as used
           FROM messages msg
           JOIN tasks t ON msg.task_id = t.id
           JOIN missions m ON t.mission_id = m.id
           WHERE msg.created_at >= ?
           GROUP BY m.id
           HAVING used > 0
           ORDER BY used DESC
           LIMIT 6`
        )
        .all(since) as TokenStats['by_mission'];

      return {
        total_today,
        warn_count,
        exceeded_count,
        by_agent,
        by_provider: [...byProvAcc.values()].sort((a, b) => b.used - a.used),
        by_mission: missionRows,
      };
    },

    // --- Mission completion check ---
    syncMissionStatus: (missionId: string) => {
      const rows = db.prepare('SELECT status FROM tasks WHERE mission_id = ?').all(missionId) as { status: TaskStatus }[];
      if (rows.length === 0) return;
      if (rows.every((r) => r.status === 'done')) {
        db.prepare("UPDATE missions SET status = 'done' WHERE id = ?").run(missionId);
      } else if (rows.some((r) => r.status === 'failed')) {
        db.prepare("UPDATE missions SET status = 'failed' WHERE id = ?").run(missionId);
      } else {
        db.prepare("UPDATE missions SET status = 'active' WHERE id = ?").run(missionId);
      }
    },
  };
}

export type OfficeDB = ReturnType<typeof createDatabase>;

function migrateSchema(db: DatabaseSync) {
  // Migrate providers CHECK constraint to allow codex_cli and agy_cli
  const provSql = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'providers'")
    .get() as { sql?: string } | undefined;
  if (provSql?.sql && !provSql.sql.includes('codex_cli')) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      BEGIN TRANSACTION;
      CREATE TABLE providers_new (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL CHECK(type IN ('gemini','openai','anthropic','ollama','codex_cli','agy_cli')),
        name TEXT NOT NULL,
        base_url TEXT NOT NULL DEFAULT '',
        api_key TEXT NOT NULL DEFAULT '',
        default_model TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      INSERT INTO providers_new SELECT * FROM providers;
      DROP TABLE providers;
      ALTER TABLE providers_new RENAME TO providers;
      COMMIT;
      PRAGMA foreign_keys = ON;
    `);
  }

  const cols = db.prepare('PRAGMA table_info(agents)').all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'tools_json')) {
    db.exec("ALTER TABLE agents ADD COLUMN tools_json TEXT NOT NULL DEFAULT '[]'");
    // Grant starter tools to existing seeded agents
    db.prepare("UPDATE agents SET tools_json = ? WHERE id IN ('ag_trend', 'ag_fact')").run(
      JSON.stringify(['fetch_url', 'read_file'])
    );
    db.prepare("UPDATE agents SET tools_json = ? WHERE id IN ('ag_writer', 'ag_seo', 'ag_ops', 'ag_backend', 'ag_qa')").run(
      JSON.stringify(['list_files', 'read_file', 'write_file'])
    );
  }
  if (!cols.some((c) => c.name === 'skills_json')) {
    db.exec("ALTER TABLE agents ADD COLUMN skills_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!cols.some((c) => c.name === 'daily_token_limit')) {
    db.exec('ALTER TABLE agents ADD COLUMN daily_token_limit INTEGER NOT NULL DEFAULT 0');
  }
  if (!cols.some((c) => c.name === 'fallback_provider_id')) {
    db.exec('ALTER TABLE agents ADD COLUMN fallback_provider_id TEXT REFERENCES providers(id) ON DELETE SET NULL');
  }
  if (!cols.some((c) => c.name === 'reasoning_effort')) {
    db.exec("ALTER TABLE agents ADD COLUMN reasoning_effort TEXT NOT NULL DEFAULT 'default'");
  }
}

function recoverAfterRestart(db: DatabaseSync) {
  // Prevent stuck locks/tasks after an unexpected server restart
  const now = new Date().toISOString();
  db.prepare("UPDATE tasks SET status = 'queued', updated_at = ? WHERE status = 'in_progress'").run(now);
  db.prepare("UPDATE agents SET status = 'idle' WHERE status = 'working'").run();
}

function seedDefaults(db: DatabaseSync) {
  const provCount = (db.prepare('SELECT COUNT(*) as c FROM providers').get() as { c: number }).c;
  const now = new Date().toISOString();

  if (provCount === 0) {
    const insProv = db.prepare(
      `INSERT INTO providers (id, type, name, base_url, api_key, default_model, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    insProv.run(
      'prov_gemini',
      'gemini',
      'Google Gemini',
      'https://generativelanguage.googleapis.com',
      process.env.GEMINI_API_KEY ?? '',
      'gemini-2.5-flash',
      1,
      now
    );
    insProv.run(
      'prov_openai',
      'openai',
      'OpenAI',
      'https://api.openai.com/v1',
      process.env.OPENAI_API_KEY ?? '',
      'gpt-4o-mini',
      1,
      now
    );
    insProv.run(
      'prov_anthropic',
      'anthropic',
      'Anthropic Claude',
      'https://api.anthropic.com',
      process.env.ANTHROPIC_API_KEY ?? '',
      'claude-3-5-sonnet-latest',
      0,
      now
    );
    insProv.run(
      'prov_ollama',
      'ollama',
      'Ollama Local',
      process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434',
      '',
      'qwen2.5:7b',
      1,
      now
    );
  }

  const deptCount = (db.prepare('SELECT COUNT(*) as c FROM departments').get() as { c: number }).c;
  if (deptCount === 0) {
    const insDept = db.prepare(
      `INSERT INTO departments (id, name, description, sort_order, created_at) VALUES (?, ?, ?, ?, ?)`
    );
    insDept.run('dept_research', 'Phòng Nghiên cứu', 'Tìm hiểu thông tin, phân tích xu hướng, kiểm chứng nguồn', 1, now);
    insDept.run('dept_content', 'Phòng Nội dung', 'Viết kịch bản, bài viết, tiêu đề và tài liệu truyền thông', 2, now);
    insDept.run('dept_tech', 'Phòng Kỹ thuật', 'Thiết kế kiến trúc, viết code, tối ưu hệ thống và kiểm thử', 3, now);
    insDept.run('dept_ops', 'Phòng Vận hành', 'Tổng hợp báo cáo, lập kế hoạch và điều phối xuất bản', 4, now);
  }

  const agentCount = (db.prepare('SELECT COUNT(*) as c FROM agents').get() as { c: number }).c;
  if (agentCount === 0) {
    const insAgent = db.prepare(
      `INSERT INTO agents (id, department_id, name, role, system_prompt, provider_id, model, default_lane, status, is_orchestrator, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'idle', ?, ?)`
    );
    insAgent.run(
      'ag_chief',
      null,
      'Điều phối trưởng',
      'Chief of Staff',
      'Bạn là Điều phối trưởng của văn phòng AI. Nhiệm vụ của bạn là phân tích mục tiêu lớn, chia thành các đầu việc rõ ràng, giao đúng vị trí chuyên môn theo đợt song song hoặc nối tiếp, và tổng hợp kết quả.',
      'prov_gemini',
      'gemini-2.5-flash',
      'api',
      1,
      now
    );
    insAgent.run(
      'ag_trend',
      'dept_research',
      'Chuyên viên Săn Trend',
      'Researcher',
      'Bạn là Chuyên viên Nghiên cứu. Hãy phân tích ngắn gọn, sắc bén, nêu rõ góc khai thác, dẫn chứng và số liệu cụ thể bằng tiếng Việt.',
      'prov_gemini',
      'gemini-2.5-flash',
      'api',
      0,
      now
    );
    insAgent.run(
      'ag_fact',
      'dept_research',
      'Kiểm chứng nguồn',
      'Fact Checker',
      'Bạn kiểm tra tính chính xác, chỉ ra giả định rủi ro và lỗ hổng logic của dữ liệu đầu vào một cách ngắn gọn.',
      'prov_gemini',
      'gemini-2.5-flash',
      'api',
      0,
      now
    );
    insAgent.run(
      'ag_writer',
      'dept_content',
      'Biên kịch Nội dung',
      'Scriptwriter',
      'Bạn là Biên kịch chuyên nghiệp. Viết nội dung tự nhiên, súc tích, có cấu trúc rõ ràng, bám sát dữ liệu từ phòng ban khác truyền sang.',
      'prov_gemini',
      'gemini-2.5-flash',
      'api',
      0,
      now
    );
    insAgent.run(
      'ag_seo',
      'dept_content',
      'Chuyên viên SEO & Tiêu đề',
      'SEO Specialist',
      'Bạn tối ưu tiêu đề, hook mở đầu, từ khóa và mô tả ngắn gọn để đạt tỷ lệ nhấp cao.',
      'prov_gemini',
      'gemini-2.5-flash',
      'api',
      0,
      now
    );
    insAgent.run(
      'ag_backend',
      'dept_tech',
      'Kỹ sư Hệ thống',
      'Systems Engineer',
      'Bạn là Kỹ sư kỹ thuật theo trường phái tối giản: đưa ra thiết kế và giải pháp ngắn nhất, sạch nhất, an toàn và không over-engineer.',
      'prov_ollama',
      'qwen2.5:7b',
      'gpu',
      0,
      now
    );
    insAgent.run(
      'ag_qa',
      'dept_tech',
      'QA / Reviewer',
      'Quality Assurance',
      'Bạn rà soát rủi ro, edge case, bảo mật và đề xuất các bước kiểm thử cụ thể.',
      'prov_gemini',
      'gemini-2.5-flash',
      'cpu',
      0,
      now
    );
    insAgent.run(
      'ag_ops',
      'dept_ops',
      'Thư ký Tổng hợp',
      'Operations',
      'Bạn tổng hợp kết quả từ các phòng ban thành bản bàn giao cuối cùng gọn gàng, rõ ràng, sẵn sàng để lãnh đạo duyệt.',
      'prov_gemini',
      'gemini-2.5-flash',
      'api',
      0,
      now
    );
  }
}
