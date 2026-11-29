import {
  createGroupConversationTarget,
  createP2PConversationTarget,
  createThreadConversationTarget,
  type ConversationTarget,
  type ConversationTargetKind,
} from "../conversation.js";
import type { ListedSession } from "../pi/sessions.js";

export const FEISHU_SESSION_SWITCH_INTERACTION_TYPE = "pi.session_switch";

export const MAX_SESSION_SWITCH_OPTIONS = 30;
const MAX_OPTION_TITLE_CHARS = 32;
const MAX_HEADER_SUBTITLE_CHARS = 40;

export interface FeishuSessionSwitchCardInput {
  conversationTarget: ConversationTarget;
  sessions: readonly ListedSession[];
}

export interface FeishuSessionSwitchCardAction {
  openId: string;
  conversationTarget: ConversationTarget;
  sessionId: string;
}

export interface FeishuSessionSwitchCardCallbackResponse {
  toast: {
    type: "info" | "success" | "warning" | "error";
    content: string;
  };
  card?: {
    type: "raw";
    data: Record<string, unknown>;
  };
}

/** 构造无状态、可长期复用的会话切换下拉卡片（Card JSON 2.0） */
export function buildFeishuSessionSwitchCardContent(
  input: FeishuSessionSwitchCardInput,
): Record<string, unknown> {
  const visibleSessions = input.sessions.slice(0, MAX_SESSION_SWITCH_OPTIONS);
  const activeSession = input.sessions.find((session) => session.isActive) ?? visibleSessions[0];
  const activeTitle = activeSession ? getSessionDisplayTitle(activeSession) : "未知";
  const activeMeta = activeSession
    ? `${Math.max(0, activeSession.messageCount)} 条消息 · ${formatSessionAge(activeSession.updatedAt)}`
    : "";

  const statusLines = [
    `**当前会话**：${escapeMarkdown(truncateText(activeTitle, 60))}`,
  ];
  if (activeMeta) {
    statusLines.push(`**状态**：${activeMeta}`);
  }
  statusLines.push(`从下方下拉列表选择即可切换（展示最近 ${visibleSessions.length} 个会话）。`);

  const elements: Array<Record<string, unknown>> = [
    {
      tag: "markdown",
      content: statusLines.join("\n"),
      text_align: "left",
    },
  ];

  if (visibleSessions.length > 0) {
    elements.push({
      tag: "select_static",
      placeholder: {
        tag: "plain_text",
        content: `选择要切换的会话（最近 ${visibleSessions.length} 个）`,
      },
      options: visibleSessions.map((session) => ({
        text: {
          tag: "plain_text",
          content: formatSessionOptionLabel(session),
        },
        value: session.sessionId,
      })),
      type: "default",
      width: "fill",
      behaviors: [
        {
          type: "callback",
          value: buildCallbackValue(input.conversationTarget),
        },
      ],
    });
  }

  return {
    schema: "2.0",
    config: {
      update_multi: true,
      width_mode: "fill",
      enable_forward: false,
    },
    header: {
      title: {
        tag: "plain_text",
        content: "切换会话",
      },
      subtitle: {
        tag: "plain_text",
        content: `当前：${truncateText(activeTitle, MAX_HEADER_SUBTITLE_CHARS)}`,
      },
      template: "blue",
      padding: "12px 12px 12px 12px",
    },
    body: {
      direction: "vertical",
      padding: "12px 12px 12px 12px",
      vertical_spacing: "8px",
      elements,
    },
  };
}

/** 解析无状态会话切换卡片的回调载荷 */
export function parseFeishuSessionSwitchCardAction(
  data: Record<string, unknown>,
): FeishuSessionSwitchCardAction | null {
  const payload = asRecord(data.event) ?? data;
  const action = asRecord(payload.action);
  const value = asRecord(action?.value);
  if (!action || !value) return null;

  const interactionType = asString(value.interaction_type ?? value.interactionType);
  if (interactionType !== FEISHU_SESSION_SWITCH_INTERACTION_TYPE) return null;

  const openId = extractOpenId(payload);
  if (!openId) return null;

  const conversationTarget = resolveTargetFromAction(value, payload, openId);
  if (!conversationTarget) return null;

  const sessionId = asOptionalString(action.option ?? value.session_id ?? value.sessionId);
  if (!sessionId) return null;

  return {
    openId,
    conversationTarget,
    sessionId,
  };
}

export function buildFeishuSessionSwitchCardResponse(
  type: FeishuSessionSwitchCardCallbackResponse["toast"]["type"],
  content: string,
  updatedCard?: Record<string, unknown>,
): FeishuSessionSwitchCardCallbackResponse {
  return {
    toast: {
      type,
      content,
    },
    ...(updatedCard
      ? {
          card: {
            type: "raw",
            data: updatedCard,
          },
        }
      : {}),
  };
}

function buildCallbackValue(target: ConversationTarget): Record<string, string> {
  return {
    interaction_type: FEISHU_SESSION_SWITCH_INTERACTION_TYPE,
    target_kind: target.kind,
    ...(target.chatId ? { target_chat_id: target.chatId } : {}),
    ...(target.threadId ? { target_thread_id: target.threadId } : {}),
  };
}

function formatSessionOptionLabel(session: ListedSession): string {
  const prefix = session.isActive ? "✓ " : "";
  const title = truncateText(getSessionDisplayTitle(session), MAX_OPTION_TITLE_CHARS);
  const count = Math.max(0, session.messageCount);
  const age = formatSessionAge(session.updatedAt);
  return `${prefix}${title} · ${count}条 · ${age}`;
}

function getSessionDisplayTitle(session: Pick<ListedSession, "name" | "firstMessage" | "sessionId">): string {
  const source = session.name?.trim() || session.firstMessage?.trim() || session.sessionId;
  const normalized = source.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
  return normalized || session.sessionId;
}

function truncateText(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) {
    return text;
  }
  return `${chars.slice(0, maxChars - 1).join("").trimEnd()}…`;
}

function formatSessionAge(updatedAt?: string): string {
  if (!updatedAt) {
    return "--";
  }

  const updated = new Date(updatedAt);
  if (Number.isNaN(updated.getTime())) {
    return "--";
  }

  const diffMs = Date.now() - updated.getTime();
  const diffMins = Math.floor(diffMs / 60_000);
  const diffHours = Math.floor(diffMs / 3_600_000);
  const diffDays = Math.floor(diffMs / 86_400_000);

  if (diffMins < 1) return "now";
  if (diffMins < 60) return `${diffMins}m`;
  if (diffHours < 24) return `${diffHours}h`;
  if (diffDays < 7) return `${diffDays}d`;
  if (diffDays < 30) return `${Math.floor(diffDays / 7)}w`;
  if (diffDays < 365) return `${Math.floor(diffDays / 30)}mo`;
  return `${Math.floor(diffDays / 365)}y`;
}

function resolveTargetFromAction(
  value: Record<string, unknown>,
  payload: Record<string, unknown>,
  openId: string,
): ConversationTarget | null {
  const kind = asString(value.target_kind ?? value.targetKind) as ConversationTargetKind | "";
  const context = asRecord(payload.context);
  const chatId = asOptionalString(value.target_chat_id ?? value.targetChatId)
    ?? asOptionalString(context?.open_chat_id ?? context?.openChatId);
  const threadId = asOptionalString(value.target_thread_id ?? value.targetThreadId);

  if (kind === "thread" && chatId && threadId) {
    return createThreadConversationTarget(chatId, threadId);
  }
  if (kind === "group" && chatId) {
    return createGroupConversationTarget(chatId);
  }
  return createP2PConversationTarget(openId);
}

function extractOpenId(payload: Record<string, unknown>): string {
  const operator = asRecord(payload.operator);
  const user = asRecord(payload.user);
  return asString(
    payload.open_id
      ?? payload.openId
      ?? operator?.open_id
      ?? operator?.openId
      ?? user?.open_id
      ?? user?.openId,
  );
}

function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}\[\]()#+\-.!|>]/g, "\\$&");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asOptionalString(value: unknown): string | undefined {
  const text = asString(value).trim();
  return text || undefined;
}
