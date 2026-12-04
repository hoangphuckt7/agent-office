import type { OfficeDB } from './db.js';
import { bus } from './events.js';
import { LaneSemaphore } from './lanes.js';
import { callLLM, type LLMCallOptions, type LLMResult } from './llm.js';
import { buildToolInstructions, ensureMissionFolder, runTool, type ToolName } from './tools.js';
import type { Agent, Mission, Provider, ResourceLane, Task } from './types.js';

export type LLMInvoker = (opts: LLMCallOptions) => Promise<LLMResult>;

function truncateSafe(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars) + '\n...[đã rút gọn tự động để chống tràn ngữ cảnh]';
}

function isRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /429|rate[_ -]?limit|quota|resource_exhausted|too many requests|overloaded/i.test(msg);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface PlannedSubtask {
  agent_id: string;
  title: string;
  prompt: string;
  stage: number;
  depends_on_indexes?: number[];
  resource_lane?: ResourceLane;
  requires_approval?: boolean;
}

export class OfficeRunner {
  private runningAgents = new Set<string>();
  private runningTasks = new Set<string>();
  private bypassBudgetTasks = new Set<string>();
  public readonly lanes: LaneSemaphore;
  private invokeLLM: LLMInvoker;
  private retryDelaysMs: number[];

  constructor(
    private db: OfficeDB,
    opts?: { lanes?: LaneSemaphore; invokeLLM?: LLMInvoker; retryDelaysMs?: number[] }
  ) {
    this.lanes = opts?.lanes ?? new LaneSemaphore();
    this.invokeLLM = opts?.invokeLLM ?? callLLM;
    this.retryDelaysMs = opts?.retryDelaysMs ?? [2000, 5000];
  }

  bypassBudgetAndRun(taskId: string) {
    const task = this.db.getTask(taskId);
    if (!task) return;
    this.bypassBudgetTasks.add(taskId);
    this.db.updateTask(taskId, { status: 'queued', error: '' });
    this.db.addMessage({
      task_id: taskId,
      sender_type: 'user',
      content: 'Đã cho phép bỏ qua hạn mức token lần này để tiếp tục chạy.',
    });
    this.db.syncMissionStatus(task.mission_id);
    bus.emit('state_changed', { reason: 'budget_overridden' });
    this.tick();
  }

  private async callWithResilience(
    task: Task,
    agent: Agent,
    primary: Provider,
    opts: Omit<LLMCallOptions, 'provider'>
  ): Promise<LLMResult> {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.retryDelaysMs.length; attempt++) {
      try {
        return await this.invokeLLM({ ...opts, provider: primary });
      } catch (err) {
        lastErr = err;
        if (!isRateLimitError(err)) throw err;
        if (attempt < this.retryDelaysMs.length) {
          await sleep(this.retryDelaysMs[attempt]);
          continue;
        }
      }
    }

    // All retries hit 429/quota -> try fallback provider if configured
    if (agent.fallback_provider_id && agent.fallback_provider_id !== primary.id) {
      const fb = this.db.getProvider(agent.fallback_provider_id);
      const fbNeedsKey = fb && fb.type !== 'ollama' && fb.type !== 'codex_cli' && fb.type !== 'agy_cli';
      if (fb && fb.enabled && (!fbNeedsKey || fb.api_key.trim())) {
        this.db.addMessage({
          task_id: task.id,
          agent_id: agent.id,
          sender_type: 'system',
          content: `[Fallback] ${primary.name} hết quota (429) → tự động chuyển sang ${fb.name} (${fb.default_model}).`,
        });
        bus.emit('state_changed', { reason: 'provider_fallback', taskId: task.id });
        return await this.invokeLLM({
          ...opts,
          provider: fb,
          model: fb.default_model,
        });
      }
    }

    const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
    throw new Error(`RATE_LIMIT: ${msg}`);
  }

  private effectiveLane(task: Task, agent?: Agent): ResourceLane {
    // Safety rule: Ollama always uses the GPU lane so local models never collide
    if (agent?.provider_id) {
      const prov = this.db.getProvider(agent.provider_id);
      if (prov?.type === 'ollama') return 'gpu';
    }
    return task.resource_lane;
  }

  private dependenciesDone(task: Task): boolean {
    let deps: string[] = [];
    try {
      deps = JSON.parse(task.depends_on_json || '[]');
    } catch {
      deps = [];
    }
    if (deps.length === 0) return true;
    return deps.every((depId) => this.db.getTask(depId)?.status === 'done');
  }

  tick(): number {
    const queued = this.db.listQueuedTasks();
    let started = 0;

    for (const task of queued) {
      if (this.runningTasks.has(task.id)) continue;
      if (!task.assigned_agent_id) continue;
      if (this.runningAgents.has(task.assigned_agent_id)) continue;
      if (!this.dependenciesDone(task)) continue;

      const agent = this.db.getAgent(task.assigned_agent_id);
      if (!agent) continue;

      const lane = this.effectiveLane(task, agent);
      if (!this.lanes.tryAcquire(lane)) continue;

      this.runningTasks.add(task.id);
      this.runningAgents.add(agent.id);
      started += 1;

      void this.executeTask(task, agent, lane);
    }

    if (started > 0) {
      bus.emit('lanes', { lanes: this.lanes.stats() });
    }
    return started;
  }

  private async executeTask(task: Task, agent: Agent, lane: ResourceLane, depth = 0): Promise<void> {
    try {
      // Layer 3: Per-agent daily token budget check (pause at 100% into review)
      const bypassed = this.bypassBudgetTasks.delete(task.id);
      if (!bypassed && agent.daily_token_limit > 0) {
        const usedToday = this.db.getAgentTokensToday(agent.id);
        if (usedToday >= agent.daily_token_limit) {
          const msg = `BUDGET_EXCEEDED: ${agent.name} đã dùng ${usedToday.toLocaleString()}/${agent.daily_token_limit.toLocaleString()} token hôm nay. Bấm "Bỏ qua hạn mức & chạy tiếp" nếu muốn tiếp tục.`;
          this.db.updateTask(task.id, { status: 'review', error: msg });
          this.db.updateAgent(agent.id, { status: 'waiting' });
          this.db.addMessage({ task_id: task.id, agent_id: agent.id, sender_type: 'system', content: msg });
          this.db.syncMissionStatus(task.mission_id);
          bus.emit('task_status', { taskId: task.id, status: 'review', error: msg });
          return;
        }
      }

      this.db.updateTask(task.id, { status: 'in_progress', error: '', resource_lane: lane });
      this.db.updateAgent(agent.id, { status: 'working' });
      bus.emit('task_status', { taskId: task.id, status: 'in_progress', lane });
      bus.emit('agent_status', { agentId: agent.id, status: 'working' });
      bus.emit('state_changed', { reason: 'task_started' });

      const provider = agent.provider_id ? this.db.getProvider(agent.provider_id) : undefined;
      if (!provider) {
        throw new Error(`Agent "${agent.name}" chưa được gắn AI Provider.`);
      }

      const upstreamContext = this.buildUpstreamContext(task);
      const colleagues = this.db
        .listAgents()
        .filter((a) => a.id !== agent.id && !a.is_orchestrator)
        .map((a) => `- ${a.id}: ${a.name} (${a.role})`)
        .join('\n');

      const helpInstruction =
        depth < 2 && colleagues
          ? `\n\nNếu thực sự cần xác nhận thông tin từ phòng ban khác, bạn có thể chèn 1 dòng duy nhất theo cú pháp: [[HELP:<agent_id>|<câu hỏi ngắn>]]\nDanh sách đồng nghiệp:\n${colleagues}`
          : '';

      let allowedTools: string[] = [];
      try {
        allowedTools = JSON.parse(agent.tools_json || '[]');
      } catch {
        allowedTools = [];
      }
      const toolInstruction = buildToolInstructions(allowedTools);

      let skillIds: string[] = [];
      try {
        skillIds = JSON.parse(agent.skills_json || '[]');
      } catch {
        skillIds = [];
      }
      const skillBlocks = skillIds
        .map((sid) => this.db.getSkill(sid))
        .filter((s): s is NonNullable<typeof s> => Boolean(s && s.content.trim()))
        .map((s) => `## SKILL: ${s.name}\n${s.content.trim()}`)
        .join('\n\n');
      const skillSection = skillBlocks ? `\n\n--- SỔ TAY SKILL ĐƯỢC TRANG BỊ ---\n${skillBlocks}` : '';

      const userPrompt = [
        `Nhiệm vụ: ${task.title}`,
        task.delegated_prompt ? `Yêu cầu chi tiết:\n${task.delegated_prompt}` : '',
        upstreamContext ? `Dữ liệu bàn giao từ các bước trước:\n${upstreamContext}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const historyMsgs = this.db
        .listMessages(task.id)
        .filter((m) => m.sender_type === 'user' || m.sender_type === 'handoff')
        .slice(-6)
        .map((m) => ({ role: 'user' as const, content: truncateSafe(m.content, 3000) }));

      const profile = this.db.getCompanyProfile();
      const companySection = profile.company_context
        ? `\n\n--- HỒ SƠ CHUNG VĂN PHÒNG (${profile.office_name}) ---\n${profile.company_context}`
        : '';

      const mission = this.db.getMission(task.mission_id);
      let folderHint = '';
      if (mission && allowedTools.some((t) => t === 'read_file' || t === 'write_file' || t === 'list_files')) {
        const missionDir = ensureMissionFolder(mission.code);
        folderHint = `\n\n--- TỦ HỒ SƠ DỰ ÁN ---\nThư mục làm việc chung của dự án ${mission.code} là "${missionDir}/" (tài liệu dùng chung toàn văn phòng nằm ở "shared/"). Khi lưu file bằng write_file, đặt tên kèm số đợt và vai trò để không ghi đè đồng nghiệp (VD: "${missionDir}/0${task.stage}-ket-qua.md").`;
      }

      const systemPrompt =
        (agent.system_prompt || `Bạn là ${agent.name}.`) +
        companySection +
        skillSection +
        folderHint +
        toolInstruction +
        helpInstruction;
      const conversation: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
        ...historyMsgs,
      ];

      let streamed = '';
      let result = await this.callWithResilience(task, agent, provider, {
        model: agent.model || provider.default_model,
        reasoningEffort: agent.reasoning_effort ?? 'default',
        messages: conversation,
        onChunk: (chunk) => {
          streamed += chunk;
          bus.emit('task_chunk', { taskId: task.id, chunk });
        },
      });

      let finalText = result.text || streamed;
      let totalTokens = result.tokensUsed;

      // Controlled built-in tool loop (max 3 tool calls per task run)
      for (let step = 0; step < 3; step++) {
        const toolMatch = finalText.match(/\[\[TOOL:([a-z_]+)\|([\s\S]*?)\]\]/);
        if (!toolMatch) break;
        const toolName = toolMatch[1].trim() as ToolName;
        const rawArgs = toolMatch[2].split('|');
        bus.emit('tool_call', {
          taskId: task.id,
          agentId: agent.id,
          tool: toolName,
          target: (rawArgs[0] || '').trim().slice(0, 80),
        });
        const toolRes = await runTool(toolName, rawArgs, allowedTools);
        this.db.addMessage({
          task_id: task.id,
          agent_id: agent.id,
          sender_type: 'system',
          content: `[Tool: ${toolName}] ${toolRes.ok ? 'OK' : 'Lỗi'} — ${toolRes.output.slice(0, 500)}`,
        });
        bus.emit('state_changed', { reason: 'tool_executed', taskId: task.id });

        conversation.push({ role: 'assistant', content: finalText });
        conversation.push({
          role: 'user',
          content: `Kết quả tool ${toolName} (${toolRes.ok ? 'thành công' : 'lỗi'}):\n${truncateSafe(toolRes.output, 6000)}\n\nHãy tiếp tục hoàn thành nhiệm vụ (nếu đã đủ thông tin thì trả kết quả cuối cùng, không gọi tool nữa).`,
        });

        streamed = '';
        result = await this.callWithResilience(task, agent, provider, {
          model: agent.model || provider.default_model,
          reasoningEffort: agent.reasoning_effort ?? 'default',
          messages: conversation,
          onChunk: (chunk) => {
            streamed += chunk;
            bus.emit('task_chunk', { taskId: task.id, chunk });
          },
        });
        finalText = result.text || streamed;
        totalTokens += result.tokensUsed;
      }

      // Controlled cross-department help (max_depth = 2, max 1 hop per run)
      const helpMatch = depth < 2 ? finalText.match(/\[\[HELP:([^|\]]+)\|([^\]]+)\]\]/) : null;
      if (helpMatch) {
        const targetId = helpMatch[1].trim();
        const question = helpMatch[2].trim();
        const helper = this.db.getAgent(targetId);
        if (helper && helper.provider_id) {
          const helperProvider = this.db.getProvider(helper.provider_id);
          if (helperProvider && helperProvider.enabled) {
            bus.emit('handoff', {
              taskId: task.id,
              fromAgentId: agent.id,
              toAgentId: helper.id,
              question,
            });
            this.db.addMessage({
              task_id: task.id,
              agent_id: agent.id,
              sender_type: 'handoff',
              content: `Hỏi ${helper.name}: ${question}`,
            });
            try {
              const helpRes = await this.invokeLLM({
                provider: helperProvider,
                model: helper.model || helperProvider.default_model,
                messages: [
                  { role: 'system', content: helper.system_prompt || `Bạn là ${helper.name}. Trả lời ngắn gọn.` },
                  { role: 'user', content: `Đồng nghiệp ${agent.name} nhờ hỗ trợ:\n${question}` },
                ],
                timeoutMs: 45_000,
              });
              this.db.addMessage({
                task_id: task.id,
                agent_id: helper.id,
                sender_type: 'handoff',
                content: `${helper.name} trả lời:\n${helpRes.text}`,
                tokens_used: helpRes.tokensUsed,
              });
              // Synthesize final answer with helper response
              const refined = await this.invokeLLM({
                provider,
                model: agent.model || provider.default_model,
                messages: [
                  { role: 'system', content: agent.system_prompt || `Bạn là ${agent.name}.` },
                  { role: 'user', content: userPrompt },
                  { role: 'assistant', content: finalText },
                  { role: 'user', content: `Phản hồi từ ${helper.name}:\n${helpRes.text}\n\nHãy chốt câu trả lời hoàn chỉnh cuối cùng (không dùng [[HELP:...]] nữa).` },
                ],
              });
              finalText = refined.text || finalText;
            } catch (helpErr) {
              this.db.addMessage({
                task_id: task.id,
                agent_id: helper.id,
                sender_type: 'system',
                content: `Không gọi được ${helper.name}: ${helpErr instanceof Error ? helpErr.message : String(helpErr)}`,
              });
            }
          }
        }
      }

      const nextStatus = task.requires_approval ? 'review' : 'done';
      this.db.updateTask(task.id, { status: nextStatus, result_md: finalText, error: '' });
      this.db.addMessage({
        task_id: task.id,
        agent_id: agent.id,
        sender_type: 'agent',
        content: finalText,
        tokens_used: totalTokens,
      });
      this.db.updateAgent(agent.id, { status: nextStatus === 'review' ? 'waiting' : 'idle' });
      this.db.syncMissionStatus(task.mission_id);
      bus.emit('task_status', { taskId: task.id, status: nextStatus });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isRateLimited = msg.startsWith('RATE_LIMIT:');
      const nextStatus = isRateLimited ? 'review' : 'failed';
      this.db.updateTask(task.id, { status: nextStatus, error: msg });
      this.db.addMessage({
        task_id: task.id,
        agent_id: agent.id,
        sender_type: 'system',
        content: isRateLimited ? `Tạm dừng do hết quota: ${msg}` : `Lỗi thực thi: ${msg}`,
      });
      this.db.updateAgent(agent.id, { status: isRateLimited ? 'waiting' : 'idle' });
      this.db.syncMissionStatus(task.mission_id);
      bus.emit('task_status', { taskId: task.id, status: nextStatus, error: msg });
    } finally {
      this.runningTasks.delete(task.id);
      this.runningAgents.delete(agent.id);
      this.lanes.release(lane);
      bus.emit('agent_status', { agentId: agent.id, status: 'idle' });
      bus.emit('lanes', { lanes: this.lanes.stats() });
      bus.emit('state_changed', { reason: 'task_finished' });
      // Immediately drain next ready task in queue
      this.tick();
    }
  }

  private buildUpstreamContext(task: Task): string {
    let deps: string[] = [];
    try {
      deps = JSON.parse(task.depends_on_json || '[]');
    } catch {
      return '';
    }
    return deps
      .map((id) => {
        const dep = this.db.getTask(id);
        if (!dep || !dep.result_md) return '';
        const ag = dep.assigned_agent_id ? this.db.getAgent(dep.assigned_agent_id) : undefined;
        return `### Từ "${dep.title}" (${ag?.name ?? 'Agent'})\n${truncateSafe(dep.result_md, 10_000)}`;
      })
      .filter(Boolean)
      .join('\n\n');
  }

  async orchestrateMission(input: {
    title: string;
    description?: string;
    departmentIds?: string[];
    requiresApprovalOnFinal?: boolean;
  }): Promise<{ mission: Mission; tasks: Task[] }> {
    const mission = this.db.createMission({ title: input.title, description: input.description });
    const allAgents = this.db.listAgents().filter((a) => !a.is_orchestrator);
    const filteredAgents =
      input.departmentIds && input.departmentIds.length > 0
        ? allAgents.filter((a) => a.department_id && input.departmentIds!.includes(a.department_id))
        : allAgents;

    const pool = filteredAgents.length > 0 ? filteredAgents : allAgents;
    const chief = this.db.getOrchestrator();
    const chiefProvider = chief?.provider_id ? this.db.getProvider(chief.provider_id) : undefined;

    let plan: PlannedSubtask[] | null = null;

    const chiefNoKey =
      chiefProvider && (chiefProvider.type === 'ollama' || chiefProvider.type === 'codex_cli' || chiefProvider.type === 'agy_cli');
    if (chief && chiefProvider && chiefProvider.enabled && (chiefNoKey || chiefProvider.api_key.trim())) {
      try {
        const roster = pool
          .map((a) => {
            let sNames: string[] = [];
            try {
              sNames = (JSON.parse(a.skills_json || '[]') as string[])
                .map((sid) => this.db.getSkill(sid)?.name)
                .filter((x): x is string => Boolean(x));
            } catch {
              sNames = [];
            }
            const sPart = sNames.length ? `, skills: [${sNames.join(', ')}]` : '';
            return `- id: "${a.id}", name: "${a.name}", role: "${a.role}", lane: "${a.default_lane}"${sPart}`;
          })
          .join('\n');

        const profile = this.db.getCompanyProfile();
        const companyNote = profile.company_context
          ? `\n\nHồ sơ chung văn phòng (${profile.office_name}):\n${profile.company_context}`
          : '';

        const res = await this.invokeLLM({
          provider: chiefProvider,
          model: chief.model || chiefProvider.default_model,
          timeoutMs: 30_000,
          messages: [
            {
              role: 'system',
              content:
                'Bạn là Điều phối trưởng. Hãy chia mục tiêu thành 2 đến 4 đầu việc gọn gàng cho các nhân sự có sẵn. CHỈ trả về JSON hợp lệ dạng mảng: [{"agent_id":"...","title":"...","prompt":"...","stage":1,"depends_on_indexes":[],"requires_approval":false}]. Các việc độc lập để cùng stage (chạy song song), việc tổng hợp để stage cao hơn và ghi depends_on_indexes là chỉ số (0-based) của các bước trước. Bước cuối cùng đặt requires_approval: true.' +
                companyNote,
            },
            {
              role: 'user',
              content: `Mục tiêu: ${input.title}\nMô tả thêm: ${input.description || 'Không có'}\n\nNhân sự khả dụng:\n${roster}`,
            },
          ],
        });

        const match = res.text.match(/\[[\s\S]*\]/);
        if (match) {
          const parsed = JSON.parse(match[0]) as PlannedSubtask[];
          if (Array.isArray(parsed) && parsed.length > 0) {
            plan = parsed.filter((p) => pool.some((a) => a.id === p.agent_id));
          }
        }
      } catch {
        // Fall back to deterministic plan below
      }
    }

    if (!plan || plan.length === 0) {
      // Deterministic fallback: pick up to 1 agent per selected department, last step depends on earlier ones
      const seenDept = new Set<string>();
      const chosen: Agent[] = [];
      for (const a of pool) {
        const key = a.department_id ?? a.id;
        if (!seenDept.has(key)) {
          seenDept.add(key);
          chosen.push(a);
        }
      }
      const picked = chosen.slice(0, 4);
      plan = picked.map((ag, idx) => {
        const isLast = picked.length > 1 && idx === picked.length - 1;
        return {
          agent_id: ag.id,
          title: `[${ag.name}] ${input.title}`,
          prompt: input.description || input.title,
          stage: isLast ? 2 : 1,
          depends_on_indexes: isLast ? picked.slice(0, -1).map((_, i) => i) : [],
          resource_lane: ag.default_lane,
          requires_approval: isLast ? (input.requiresApprovalOnFinal ?? true) : false,
        };
      });
    }

    const created: Task[] = [];
    for (let i = 0; i < plan.length; i++) {
      const step = plan[i];
      const ag = this.db.getAgent(step.agent_id) ?? pool[0];
      const depIds = (step.depends_on_indexes ?? [])
        .map((idx) => created[idx]?.id)
        .filter((x): x is string => Boolean(x));

      const t = this.db.createTask({
        mission_id: mission.id,
        department_id: ag?.department_id ?? null,
        assigned_agent_id: ag?.id ?? null,
        stage: step.stage || 1,
        depends_on: depIds,
        resource_lane: step.resource_lane ?? ag?.default_lane ?? 'api',
        title: step.title,
        delegated_prompt: step.prompt,
        requires_approval: step.requires_approval ?? (i === plan.length - 1 && (input.requiresApprovalOnFinal ?? true)),
      });
      created.push(t);
    }

    bus.emit('state_changed', { reason: 'mission_created', missionId: mission.id });
    this.tick();
    return { mission, tasks: created };
  }
}
