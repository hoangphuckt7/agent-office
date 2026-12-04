import { getCLIQuotas } from './cli-provider.js';
import type { OfficeDB } from './db.js';
import { bus } from './events.js';
import type { OfficeRunner } from './runner.js';

interface TgUpdate {
  update_id: number;
  message?: {
    chat: { id: number };
    text?: string;
  };
  callback_query?: {
    id: string;
    message?: { chat: { id: number }; message_id: number };
    data?: string;
  };
}

export class TelegramBridge {
  private running = false;
  private offset = 0;
  private lastSeenChatId: string | undefined;
  private abortCtrl: AbortController | null = null;
  private unsubBus: (() => void) | null = null;

  constructor(
    private db: OfficeDB,
    private runner: OfficeRunner
  ) {}

  private async tgApi<T = unknown>(token: string, method: string, body?: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = (await res.json()) as { ok: boolean; result?: T; description?: string };
    if (!json.ok) {
      throw new Error(`Telegram ${method}: ${json.description ?? res.statusText}`);
    }
    return json.result as T;
  }

  start() {
    this.stop();
    const cfg = this.db.getTelegramConfig();
    if (!cfg.enabled || !cfg.bot_token) return;

    this.running = true;
    this.unsubBus = bus.subscribe((ev) => {
      if (ev.type === 'task_status') {
        void this.notifyTaskStatus(String(ev.payload.taskId ?? ''), String(ev.payload.status ?? ''));
      }
    });

    void this.pollLoop();
  }

  stop() {
    this.running = false;
    this.abortCtrl?.abort();
    this.abortCtrl = null;
    this.unsubBus?.();
    this.unsubBus = null;
  }

  private async pollLoop() {
    while (this.running) {
      const cfg = this.db.getTelegramConfig();
      if (!cfg.enabled || !cfg.bot_token) {
        this.stop();
        return;
      }

      try {
        this.abortCtrl = new AbortController();
        const res = await fetch(
          `https://api.telegram.org/bot${cfg.bot_token}/getUpdates?timeout=25&offset=${this.offset}`,
          { signal: this.abortCtrl.signal }
        );
        const json = (await res.json()) as { ok: boolean; result?: TgUpdate[] };
        if (json.ok && Array.isArray(json.result)) {
          for (const upd of json.result) {
            this.offset = upd.update_id + 1;
            await this.handleUpdate(cfg.bot_token, cfg.chat_id, upd);
          }
        }
      } catch (err) {
        if (!this.running) return;
        // Back off briefly on network hiccup
        await new Promise((r) => setTimeout(r, 3000));
        if (err instanceof Error && err.name === 'AbortError') return;
      }
    }
  }

  private async handleUpdate(token: string, allowedChatId: string, upd: TgUpdate) {
    // 1. Handle inline button clicks
    if (upd.callback_query) {
      const cq = upd.callback_query;
      const chatId = String(cq.message?.chat.id ?? '');
      if (!allowedChatId || chatId !== allowedChatId) {
        await this.tgApi(token, 'answerCallbackQuery', {
          callback_query_id: cq.id,
          text: 'Chat ID chưa được cấp quyền.',
          show_alert: true,
        }).catch(() => {});
        return;
      }

      const [action, taskId] = (cq.data ?? '').split(':');
      const task = taskId ? this.db.getTask(taskId) : undefined;
      if (!task) {
        await this.tgApi(token, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'Task không tồn tại.' }).catch(() => {});
        return;
      }

      let ack = 'Đã xử lý';
      if (action === 'approve') {
        this.db.updateTask(task.id, { status: 'done' });
        if (task.assigned_agent_id) this.db.updateAgent(task.assigned_agent_id, { status: 'idle' });
        this.db.addMessage({ task_id: task.id, sender_type: 'user', content: 'Đã duyệt hoàn thành qua Telegram.' });
        this.db.syncMissionStatus(task.mission_id);
        bus.emit('state_changed', { reason: 'task_approved_tg' });
        this.runner.tick();
        ack = '✅ Đã duyệt hoàn thành!';
      } else if (action === 'retry') {
        this.db.updateTask(task.id, { status: 'queued', error: '' });
        this.db.syncMissionStatus(task.mission_id);
        bus.emit('state_changed', { reason: 'task_retried_tg' });
        this.runner.tick();
        ack = '🔁 Đã đưa vào hàng đợi chạy lại!';
      } else if (action === 'override') {
        this.runner.bypassBudgetAndRun(task.id);
        ack = '⚡ Đã bỏ qua hạn mức & chạy tiếp!';
      }

      await this.tgApi(token, 'answerCallbackQuery', { callback_query_id: cq.id, text: ack }).catch(() => {});
      await this.tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: `${ack}\n• ${task.title}`,
      }).catch(() => {});
      return;
    }

    // 2. Handle text messages
    const msg = upd.message;
    if (!msg?.text) return;
    const chatId = String(msg.chat.id);
    this.lastSeenChatId = chatId;
    const text = msg.text.trim();

    if (text === '/start' || text === '/myid') {
      const bound = allowedChatId === chatId;
      await this.tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: [
          `🤖 Văn phòng Trợ lý Agent (Telegram Bridge)`,
          `• Chat ID của bạn: ${chatId}`,
          bound
            ? '• Trạng thái: Đã xác thực ✅'
            : '• Chưa gắn quyền: Hãy dán Chat ID này vào Cấu hình → Hồ sơ chung trên web để kích hoạt điều khiển.',
          '',
          'Lệnh hỗ trợ:',
          '/new <mục tiêu> — Giao dự án mới cho Điều phối trưởng',
          '/status — Xem tiến độ, khe tài nguyên & hạn mức CLI',
          '/pending — Xem các bước đang chờ duyệt',
        ].join('\n'),
      }).catch(() => {});
      return;
    }

    // Strict allowlist check for all operational commands
    if (!allowedChatId || chatId !== allowedChatId) {
      await this.tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: `⛔ Chat ID ${chatId} chưa được cấp quyền điều khiển văn phòng này.`,
      }).catch(() => {});
      return;
    }

    if (text === '/status') {
      const missions = this.db.listMissions().filter((m) => m.status === 'active');
      const tasks = this.db.listTasks();
      const running = tasks.filter((t) => t.status === 'in_progress').length;
      const review = tasks.filter((t) => t.status === 'review').length;
      const lanes = this.runner.lanes.stats();
      const stats = this.db.getTokenStatsToday('day');
      const cliLines = getCLIQuotas().map(
        (c) => `• ${c.label}: 5h ${c.primary?.disabled ? 'tạm khóa' : `${Math.round(c.primary?.used_percent ?? 0)}%`} | Tuần ${Math.round(c.secondary?.used_percent ?? 0)}%`
      );
      const lines = [
        `📊 Trạng thái Văn phòng`,
        `• Dự án đang chạy: ${missions.length}`,
        `• Việc đang xử lý: ${running} | Chờ duyệt: ${review}`,
        `• Khe tài nguyên: API ${lanes.api.active}/${lanes.api.limit} · CPU ${lanes.cpu.active}/${lanes.cpu.limit} · GPU ${lanes.gpu.active}/${lanes.gpu.limit}`,
        `• Token hôm nay: ${stats.total_today.toLocaleString()}`,
        ...(cliLines.length ? ['', 'Hạn mức gói CLI:', ...cliLines] : []),
      ];
      await this.tgApi(token, 'sendMessage', { chat_id: chatId, text: lines.join('\n') }).catch(() => {});
      return;
    }

    if (text === '/pending') {
      const pending = this.db.listTasks().filter((t) => t.status === 'review');
      if (pending.length === 0) {
        await this.tgApi(token, 'sendMessage', { chat_id: chatId, text: '✅ Hiện không có việc nào đang chờ duyệt.' }).catch(() => {});
        return;
      }
      for (const t of pending.slice(0, 5)) {
        await this.notifyTaskStatus(t.id, 'review');
      }
      return;
    }

    if (text.startsWith('/new ')) {
      const title = text.slice(5).trim();
      if (!title) return;
      await this.tgApi(token, 'sendMessage', {
        chat_id: chatId,
        text: `⏳ Đang giao cho Điều phối trưởng lập kế hoạch: "${title}"...`,
      }).catch(() => {});
      try {
        const { mission, tasks } = await this.runner.orchestrateMission({ title, requiresApprovalOnFinal: true });
        const stepLines = tasks.map((t) => {
          const ag = t.assigned_agent_id ? this.db.getAgent(t.assigned_agent_id) : undefined;
          return `  - Đợt ${t.stage}: ${t.title} (${ag?.name ?? 'Agent'})`;
        });
        await this.tgApi(token, 'sendMessage', {
          chat_id: chatId,
          text: `🚀 Đã tạo dự án ${mission.code}: ${mission.title}\n${stepLines.join('\n')}`,
        }).catch(() => {});
      } catch (err) {
        await this.tgApi(token, 'sendMessage', {
          chat_id: chatId,
          text: `❌ Không tạo được dự án: ${err instanceof Error ? err.message : String(err)}`,
        }).catch(() => {});
      }
      return;
    }

    await this.tgApi(token, 'sendMessage', {
      chat_id: chatId,
      text: 'Dùng /new <mục tiêu>, /status hoặc /pending để điều khiển văn phòng.',
    }).catch(() => {});
  }

  private async notifyTaskStatus(taskId: string, status: string) {
    if (status !== 'review' && status !== 'failed') return;
    const cfg = this.db.getTelegramConfig();
    if (!cfg.enabled || !cfg.bot_token || !cfg.chat_id) return;

    const task = this.db.getTask(taskId);
    if (!task) return;
    const mission = this.db.getMission(task.mission_id);
    const ag = task.assigned_agent_id ? this.db.getAgent(task.assigned_agent_id) : undefined;

    const isBudget = task.error.startsWith('BUDGET_EXCEEDED:');
    const header =
      status === 'failed'
        ? `❌ Lỗi bước [${mission?.code ?? ''}]`
        : isBudget
          ? `⚠️ Chạm trần Token [${mission?.code ?? ''}]`
          : `🟡 Chờ duyệt [${mission?.code ?? ''}]`;

    const preview = (task.error || task.result_md || '(Chưa có nội dung)').slice(0, 900);
    const text = `${header}\n• ${task.title}\n• Phụ trách: ${ag?.name ?? 'Agent'}\n\n${preview}`;

    const buttons =
      status === 'failed'
        ? [[{ text: '🔁 Chạy lại', callback_data: `retry:${task.id}` }]]
        : isBudget
          ? [[{ text: '⚡ Bỏ qua hạn mức & chạy tiếp', callback_data: `override:${task.id}` }]]
          : [
              [
                { text: '✅ Duyệt hoàn thành', callback_data: `approve:${task.id}` },
                { text: '🔁 Chạy lại', callback_data: `retry:${task.id}` },
              ],
            ];

    await this.tgApi(cfg.bot_token, 'sendMessage', {
      chat_id: cfg.chat_id,
      text,
      reply_markup: { inline_keyboard: buttons },
    }).catch(() => {});
  }

  async testAndDetect(): Promise<{ ok: boolean; message: string; detected_chat_id?: string }> {
    const cfg = this.db.getTelegramConfig();
    if (!cfg.bot_token) return { ok: false, message: 'Chưa nhập Telegram Bot Token.' };
    try {
      const me = await this.tgApi<{ username?: string; first_name?: string }>(cfg.bot_token, 'getMe');
      let detected_chat_id: string | undefined;

      if (!cfg.chat_id) {
        if (this.lastSeenChatId) {
          detected_chat_id = this.lastSeenChatId;
        } else if (!this.running) {
          const updates = await this.tgApi<TgUpdate[]>(cfg.bot_token, 'getUpdates', { limit: 10 }, 8000);
          const lastMsg = [...updates].reverse().find((u) => u.message?.chat?.id);
          if (lastMsg?.message?.chat.id) {
            detected_chat_id = String(lastMsg.message.chat.id);
          }
        }
      } else {
        await this.tgApi(cfg.bot_token, 'sendMessage', {
          chat_id: cfg.chat_id,
          text: `✅ Kết nối thành công từ Văn phòng Trợ lý Agent (@${me.username ?? 'bot'})!`,
        });
      }

      return {
        ok: true,
        detected_chat_id,
        message: cfg.chat_id
          ? `Kết nối @${me.username} OK & đã gửi tin nhắn test tới Chat ID ${cfg.chat_id}!`
          : detected_chat_id
            ? `Kết nối @${me.username} OK! Tự động phát hiện Chat ID: ${detected_chat_id} (hãy bấm Lưu).`
            : `Kết nối @${me.username} OK! Hãy mở Telegram nhắn /start cho @${me.username} rồi bấm nút này lần nữa để tự lấy Chat ID.`,
      };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }
}
