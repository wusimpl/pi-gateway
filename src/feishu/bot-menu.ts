import type { BridgeCommand } from "../app/commands.js";
import type { ThinkingLevel, UserIdentity } from "../types.js";

const VALID_THINKING_LEVELS = new Set<ThinkingLevel>([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export interface FeishuBotMenuEvent {
  eventId?: string;
  eventKey: string;
  timestamp?: number;
  identity: UserIdentity;
}

export type FeishuBotMenuAction =
  | { kind: "open_model_panel" }
  | { kind: "switch_model"; modelRef: string }
  | { kind: "set_thinking"; level: ThinkingLevel }
  | { kind: "toggle_route" }
  | { kind: "bridge_command"; command: BridgeCommand }
  | { kind: "unknown"; eventKey: string };

/** 解析飞书机器人自定义菜单事件（application.bot.menu_v6） */
export function parseFeishuBotMenuEvent(
  data: Record<string, unknown>,
): FeishuBotMenuEvent | null {
  const payload = asRecord(data.event) ?? data;
  const header = asRecord(data.header);
  const operator = asRecord(payload.operator);
  const operatorId = asRecord(operator?.operator_id ?? operator?.operatorId);

  const openId = asString(
    operatorId?.open_id
      ?? operatorId?.openId
      ?? operator?.open_id
      ?? operator?.openId
      ?? payload.open_id
      ?? payload.openId,
  ).trim();
  const eventKey = asString(payload.event_key ?? payload.eventKey).trim();
  if (!openId || !eventKey) {
    return null;
  }

  const userId = asOptionalString(operatorId?.user_id ?? operatorId?.userId);
  const name = asOptionalString(operator?.operator_name ?? operator?.operatorName);
  const eventId = asOptionalString(
    payload.event_id
      ?? payload.eventId
      ?? header?.event_id
      ?? header?.eventId
      ?? data.event_id
      ?? data.uuid,
  );
  const rawTimestamp = payload.timestamp ?? data.timestamp;
  const timestamp = typeof rawTimestamp === "number"
    ? rawTimestamp
    : (typeof rawTimestamp === "string" && /^\d+$/.test(rawTimestamp) ? Number(rawTimestamp) : undefined);

  return {
    eventId,
    eventKey,
    timestamp,
    identity: {
      openId,
      ...(userId ? { userId } : {}),
      ...(name ? { name } : {}),
    },
  };
}

/** 将开发者后台配置的菜单 event_key 映射为具体动作 */
export function resolveFeishuBotMenuAction(eventKey: string): FeishuBotMenuAction {
  const trimmed = eventKey.trim();
  const lower = trimmed.toLowerCase();

  if (
    lower === "switch_model"
    || lower === "model"
    || lower === "models"
    || lower === "model_panel"
    || lower === "open_model_panel"
  ) {
    return { kind: "open_model_panel" };
  }

  if (lower.startsWith("model:") || lower.startsWith("switch_model:")) {
    const colonIndex = trimmed.indexOf(":");
    const modelRef = trimmed.slice(colonIndex + 1).trim();
    if (modelRef) {
      return { kind: "switch_model", modelRef };
    }
    return { kind: "open_model_panel" };
  }

  if (lower.startsWith("think:")) {
    const level = lower.slice("think:".length).trim() as ThinkingLevel;
    if (VALID_THINKING_LEVELS.has(level)) {
      return { kind: "set_thinking", level };
    }
  }

  if (lower === "route_toggle" || lower === "toggle_route") {
    return { kind: "toggle_route" };
  }

  if (lower === "new" || lower === "new_session") {
    return { kind: "bridge_command", command: { name: "new", args: "" } };
  }

  if (lower === "status") {
    return { kind: "bridge_command", command: { name: "status", args: "" } };
  }

  if (lower === "stop") {
    return { kind: "bridge_command", command: { name: "stop", args: "" } };
  }

  return { kind: "unknown", eventKey: trimmed };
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
