import {
  createGroupConversationTarget,
  createP2PConversationTarget,
  createThreadConversationTarget,
  type ConversationTarget,
  type ConversationTargetKind,
} from "../conversation.js";
import type { AvailableModelInfo } from "../pi/models.js";
import type {
  ModelPreference,
  ModelRouteSlot,
  ModelRoutingConfig,
  ThinkingLevel,
} from "../types.js";

export const FEISHU_MODEL_SWITCH_INTERACTION_TYPE = "pi.model_switch";

const MAX_QUICK_MODELS = 4;
const MAX_SELECT_OPTIONS = 200;

const THINKING_LEVEL_OPTIONS: ReadonlyArray<{ value: ThinkingLevel; label: string }> = [
  { value: "off", label: "off（关闭）" },
  { value: "minimal", label: "minimal（极低）" },
  { value: "low", label: "low（低）" },
  { value: "medium", label: "medium（中）" },
  { value: "high", label: "high（高）" },
  { value: "xhigh", label: "xhigh（极高）" },
  { value: "max", label: "max（最高）" },
];

export type FeishuModelSwitchActionType =
  | "select_model"
  | "select_thinking"
  | "select_slot"
  | "toggle_route";

export interface FeishuModelSwitchCardInput {
  conversationTarget: ConversationTarget;
  availableModels: AvailableModelInfo[];
  currentModelLabel?: string;
  thinkingLevel?: ThinkingLevel;
  modelRouting?: ModelRoutingConfig;
  recentModels?: readonly ModelPreference[];
  activeSlot?: ModelRouteSlot;
}

export interface FeishuModelSwitchCardAction {
  openId: string;
  actionType: FeishuModelSwitchActionType;
  slot: ModelRouteSlot;
  conversationTarget: ConversationTarget;
  modelRef?: string;
  thinkingLevel?: ThinkingLevel;
  nextSlot?: ModelRouteSlot;
}

export interface FeishuModelSwitchCardCallbackResponse {
  toast: {
    type: "info" | "success" | "warning" | "error";
    content: string;
  };
  card?: {
    type: "raw";
    data: Record<string, unknown>;
  };
}

/** 构造无状态、可置顶长期复用的模型切换面板卡片（Card JSON 2.0） */
export function buildFeishuModelSwitchCardContent(
  input: FeishuModelSwitchCardInput,
): Record<string, unknown> {
  const slot: ModelRouteSlot = input.activeSlot ?? "heavy";
  const slotLabel = formatSlotLabel(slot);
  const slotModelLabel = getSlotModelLabel(slot, input.modelRouting, input.currentModelLabel);
  const thinkingLevel = input.thinkingLevel ?? "off";
  const routeEnabled = Boolean(input.modelRouting?.enabled);
  const quickModels = resolveQuickModels(
    input.availableModels,
    input.recentModels,
    input.modelRouting,
    input.currentModelLabel,
  );

  const statusLines = [
    `**当前模型**：${escapeMarkdown(input.currentModelLabel ?? "未知")}　|　**推理**：${thinkingLevel}　|　**路由**：${routeEnabled ? "开启" : "关闭"}`,
  ];
  if (slot !== "heavy" || routeEnabled) {
    statusLines.push(
      `heavy：${escapeMarkdown(formatPreference(input.modelRouting?.heavyModel) ?? input.currentModelLabel ?? "未设置")}　|　light：${escapeMarkdown(formatPreference(input.modelRouting?.lightModel) ?? "未设置")}　|　router：${escapeMarkdown(formatPreference(input.modelRouting?.routerModel) ?? "未设置")}`,
    );
  }
  statusLines.push(`点击按钮一键切换**${slotLabel}**，可将此卡片置顶随时复用。`);

  const elements: Array<Record<string, unknown>> = [
    {
      tag: "markdown",
      content: statusLines.join("\n"),
      text_align: "left",
    },
  ];

  // 常用 / 最近使用模型快捷按钮
  for (const model of quickModels) {
    const modelRef = `${model.provider}/${model.id}`;
    const isSelected = slotModelLabel === modelRef;
    const buttonText = `${isSelected ? "✓ " : ""}${model.id} · ${model.provider}`;
    elements.push({
      tag: "button",
      text: {
        tag: "plain_text",
        content: buttonText,
      },
      type: isSelected ? "primary" : "default",
      width: "fill",
      size: "small",
      behaviors: [
        {
          type: "callback",
          value: buildCallbackValue(input.conversationTarget, {
            actionType: "select_model",
            slot,
            modelRef,
          }),
        },
      ],
    });
  }

  // 全量可用模型下拉框
  if (input.availableModels.length > 0) {
    elements.push({
      tag: "select_static",
      placeholder: {
        tag: "plain_text",
        content: `选择其他${slotLabel}（共 ${input.availableModels.length} 个可用模型）`,
      },
      options: input.availableModels.slice(0, MAX_SELECT_OPTIONS).map((model) => ({
        text: {
          tag: "plain_text",
          content: `${model.order}. ${model.label}`,
        },
        value: `${model.provider}/${model.id}`,
      })),
      type: "default",
      width: "fill",
      behaviors: [
        {
          type: "callback",
          value: buildCallbackValue(input.conversationTarget, {
            actionType: "select_model",
            slot,
          }),
        },
      ],
    });
  }

  // 推理强度快捷下拉框
  elements.push({
    tag: "select_static",
    placeholder: {
      tag: "plain_text",
      content: `调整推理强度（当前：${thinkingLevel}）`,
    },
    options: THINKING_LEVEL_OPTIONS.map((item) => ({
      text: {
        tag: "plain_text",
        content: item.value === thinkingLevel ? `✓ ${item.label}` : item.label,
      },
      value: item.value,
    })),
    type: "default",
    width: "fill",
    behaviors: [
      {
        type: "callback",
        value: buildCallbackValue(input.conversationTarget, {
          actionType: "select_thinking",
          slot,
        }),
      },
    ],
  });

  // 槽位切换下拉框（默认切主模型 heavy，需要改 light / router 时原地切换面板）
  elements.push({
    tag: "select_static",
    placeholder: {
      tag: "plain_text",
      content: `切换配置槽位（当前：${slotLabel}）`,
    },
    options: [
      { text: { tag: "plain_text", content: `${slot === "heavy" ? "✓ " : ""}主模型（heavy）` }, value: "heavy" },
      { text: { tag: "plain_text", content: `${slot === "light" ? "✓ " : ""}轻量模型（light）` }, value: "light" },
      { text: { tag: "plain_text", content: `${slot === "router" ? "✓ " : ""}路由模型（router）` }, value: "router" },
    ],
    type: "default",
    width: "fill",
    behaviors: [
      {
        type: "callback",
        value: buildCallbackValue(input.conversationTarget, {
          actionType: "select_slot",
          slot,
        }),
      },
    ],
  });

  // 路由开关按钮
  elements.push({
    tag: "button",
    text: {
      tag: "plain_text",
      content: routeEnabled ? "关闭自动路由（当前：已开启）" : "开启自动路由（当前：已关闭）",
    },
    type: "default",
    width: "fill",
    size: "small",
    behaviors: [
      {
        type: "callback",
        value: buildCallbackValue(input.conversationTarget, {
          actionType: "toggle_route",
          slot,
        }),
      },
    ],
  });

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
        content: "切换模型",
      },
      subtitle: {
        tag: "plain_text",
        content: `${slotLabel}：${slotModelLabel ?? "未设置"}`,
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

/** 解析无状态模型切换卡片的回调载荷 */
export function parseFeishuModelSwitchCardAction(
  data: Record<string, unknown>,
): FeishuModelSwitchCardAction | null {
  const payload = asRecord(data.event) ?? data;
  const action = asRecord(payload.action);
  const value = asRecord(action?.value);
  if (!action || !value) return null;

  const interactionType = asString(value.interaction_type ?? value.interactionType);
  if (interactionType !== FEISHU_MODEL_SWITCH_INTERACTION_TYPE) return null;

  const openId = extractOpenId(payload);
  if (!openId) return null;

  const actionType = parseActionType(asString(value.action_type ?? value.actionType));
  if (!actionType) return null;

  const slot = parseSlot(asString(value.slot)) ?? "heavy";
  const conversationTarget = resolveTargetFromAction(value, payload, openId);
  if (!conversationTarget) return null;

  const selectedOption = asOptionalString(action.option);

  if (actionType === "select_model") {
    const modelRef = asOptionalString(value.model_ref ?? value.modelRef) ?? selectedOption;
    if (!modelRef) return null;
    return {
      openId,
      actionType,
      slot,
      conversationTarget,
      modelRef,
    };
  }

  if (actionType === "select_thinking") {
    const level = parseThinkingLevel(selectedOption ?? asOptionalString(value.thinking_level));
    if (!level) return null;
    return {
      openId,
      actionType,
      slot,
      conversationTarget,
      thinkingLevel: level,
    };
  }

  if (actionType === "select_slot") {
    const nextSlot = parseSlot(selectedOption ?? asString(value.next_slot));
    if (!nextSlot) return null;
    return {
      openId,
      actionType,
      slot,
      conversationTarget,
      nextSlot,
    };
  }

  return {
    openId,
    actionType: "toggle_route",
    slot,
    conversationTarget,
  };
}

export function buildFeishuModelSwitchCardResponse(
  type: FeishuModelSwitchCardCallbackResponse["toast"]["type"],
  content: string,
  updatedCard?: Record<string, unknown>,
): FeishuModelSwitchCardCallbackResponse {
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

function buildCallbackValue(
  target: ConversationTarget,
  input: {
    actionType: FeishuModelSwitchActionType;
    slot: ModelRouteSlot;
    modelRef?: string;
  },
): Record<string, string> {
  return {
    interaction_type: FEISHU_MODEL_SWITCH_INTERACTION_TYPE,
    action_type: input.actionType,
    slot: input.slot,
    target_kind: target.kind,
    ...(target.chatId ? { target_chat_id: target.chatId } : {}),
    ...(target.threadId ? { target_thread_id: target.threadId } : {}),
    ...(input.modelRef ? { model_ref: input.modelRef } : {}),
  };
}

function resolveQuickModels(
  availableModels: AvailableModelInfo[],
  recentModels: readonly ModelPreference[] | undefined,
  modelRouting: ModelRoutingConfig | undefined,
  currentModelLabel: string | undefined,
): AvailableModelInfo[] {
  const byLabel = new Map<string, AvailableModelInfo>();
  for (const model of availableModels) {
    byLabel.set(`${model.provider}/${model.id}`, model);
  }

  const picked: AvailableModelInfo[] = [];
  const seen = new Set<string>();
  const addByLabel = (label: string | undefined) => {
    if (!label || seen.has(label) || picked.length >= MAX_QUICK_MODELS) return;
    const matched = byLabel.get(label);
    if (!matched) return;
    seen.add(label);
    picked.push(matched);
  };

  // 1. 当前生效模型优先展示，便于确认状态与来回切
  addByLabel(currentModelLabel);
  // 2. 最近主动切换过的常用模型
  for (const recent of recentModels ?? []) {
    addByLabel(formatPreference(recent));
  }
  // 3. 已配置路由槽位模型
  addByLabel(formatPreference(modelRouting?.heavyModel));
  addByLabel(formatPreference(modelRouting?.lightModel));
  addByLabel(formatPreference(modelRouting?.routerModel));
  // 4. 不足 4 个时用可用列表补齐
  for (const model of availableModels) {
    addByLabel(`${model.provider}/${model.id}`);
    if (picked.length >= MAX_QUICK_MODELS) break;
  }

  return picked;
}

function getSlotModelLabel(
  slot: ModelRouteSlot,
  modelRouting: ModelRoutingConfig | undefined,
  currentModelLabel: string | undefined,
): string | undefined {
  if (slot === "router") return formatPreference(modelRouting?.routerModel);
  if (slot === "light") return formatPreference(modelRouting?.lightModel);
  return formatPreference(modelRouting?.heavyModel) ?? currentModelLabel;
}

function formatSlotLabel(slot: ModelRouteSlot): string {
  if (slot === "router") return "路由模型";
  if (slot === "light") return "轻量模型";
  return "主模型";
}

function formatPreference(pref?: ModelPreference): string | undefined {
  const provider = pref?.provider?.trim();
  const id = pref?.id?.trim();
  if (!provider || !id) return undefined;
  return `${provider}/${id}`;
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

function parseActionType(raw: string): FeishuModelSwitchActionType | null {
  if (
    raw === "select_model"
    || raw === "select_thinking"
    || raw === "select_slot"
    || raw === "toggle_route"
  ) {
    return raw;
  }
  return null;
}

function parseSlot(raw: string): ModelRouteSlot | null {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "heavy" || normalized === "light" || normalized === "router") {
    return normalized;
  }
  return null;
}

function parseThinkingLevel(raw: string | undefined): ThinkingLevel | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase();
  const matched = THINKING_LEVEL_OPTIONS.find((item) => item.value === normalized);
  return matched ? matched.value : null;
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
