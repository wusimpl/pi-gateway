import { homedir } from "node:os";
import type { AvailableModelInfo } from "../pi/models.js";
import type { ModelRouteSlot, ModelRoutingConfig, ThinkingLevel, ToolCallsDisplayMode } from "../types.js";
import { logger } from "./logger.js";
import { RESTART_MESSAGE } from "./restart.js";
import { STOP_MESSAGE } from "./stop.js";

/** 桥接层命令列表（不含斜杠） */
const BRIDGE_COMMANDS = [
  "commands",
  "new",
  "reset",
  "status",
  "context",
  "skills",
  "model",
  "route",
  "sessions",
  "resume",
  "settings",
  "tools",
  "toolcalls",
  "skill-folder",
  "stop",
  "next",
  "restart",
  "cron",
  "stt",
  "stream",
  "reaction",
  "group",
  "p2p",
  "skillstat",
  "admin",
] as const;
export type BridgeCommandName = (typeof BRIDGE_COMMANDS)[number];

interface BridgeContextFile {
  path: string;
}

interface BridgeSkillInfo {
  filePath: string;
  scope?: string;
}

interface BridgeListedSession {
  order: number;
  sessionId: string;
  isActive: boolean;
  name?: string;
  firstMessage?: string;
  messageCount: number;
  updatedAt?: string;
}

interface BridgeToolStatus {
  name: string;
  enabled: boolean;
}

interface BridgeSkillUsageRecord {
  name: string;
  count: number;
  lastUsedAt: string;
}

export interface BridgeCommand {
  name: BridgeCommandName;
  args: string;
}

interface BridgeCommandContext {
  openId?: string;
  sessionId?: string;
  createdAt?: string;
  piSessionFile?: string;
  workspaceDir?: string;
  currentModel?: string;
  currentThinkingLevel?: ThinkingLevel;
  previousModel?: string;
  availableModelCount?: number;
  modelRouting?: ModelRoutingConfig;
  modelRouteSlot?: ModelRouteSlot;
  routeEnabled?: boolean;
  streamingEnabled?: boolean;
  memoryEnabled?: boolean;
  requestedThinkingLevel?: ThinkingLevel;
  effectiveThinkingLevel?: ThinkingLevel;
  availableModels?: Array<Pick<AvailableModelInfo, "order" | "id" | "label" | "name">>;
  requestedProvider?: string;
  contextFiles?: BridgeContextFile[];
  skills?: BridgeSkillInfo[];
  tools?: BridgeToolStatus[];
  toolCallsDisplayMode?: ToolCallsDisplayMode;
  toolCallsVisibleCount?: number;
  globalAgentsSkillsEnabled?: boolean;
  sessions?: BridgeListedSession[];
  sessionsPage?: number;
  sessionsTotalPages?: number;
  sessionsTotalCount?: number;
  skillUsage?: BridgeSkillUsageRecord[];
  skillUsagePage?: number;
  skillUsageTotalPages?: number;
  skillUsageTotalCount?: number;
}

/**
 * 解析用户消息，判断是否为桥接层命令
 * 返回 null 表示不是桥接层命令，应透传给 Pi
 */
export function parseBridgeCommand(text: string): BridgeCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) {
    return null;
  }

  const body = trimmed.slice(1);
  const firstWhitespace = body.search(/\s/);
  const rawName = firstWhitespace === -1 ? body : body.slice(0, firstWhitespace);
  const args = firstWhitespace === -1 ? "" : body.slice(firstWhitespace).trim();

  if (!BRIDGE_COMMANDS.includes(rawName as BridgeCommandName)) {
    return null;
  }

  return {
    name: rawName as BridgeCommandName,
    args,
  };
}

/** 处理桥接层命令，返回回复文本 */
export function handleBridgeCommand(
  command: BridgeCommandName | BridgeCommand,
  context: BridgeCommandContext,
): string {
  const normalized = typeof command === "string" ? { name: command, args: "" } : command;
  logger.info("桥接层命令", {
    command: normalized.name,
    openId: context.openId,
    sessionId: context.sessionId,
    args: normalized.args,
  });

  switch (normalized.name) {
    case "new":
      return formatSessionCommandReply("✅ 已创建新会话", context.currentModel);
    case "reset":
      return formatSessionCommandReply("✅ 已重置会话", context.currentModel);
    case "status": {
      const lines = [`📋 当前会话: ${context.sessionId ?? "unknown"}`];
      if (context.currentModel) lines.push(`🤖 当前模型: ${context.currentModel}`);
      if (context.createdAt) lines.push(`🕐 创建时间: ${context.createdAt}`);
      if (context.piSessionFile) {
        // 仅展示文件名，避免泄露服务端目录结构
        const fileName = context.piSessionFile.split(/[\/\\]/).pop() ?? context.piSessionFile;
        lines.push(`📁 Session: ${fileName}`);
      }
      if (context.workspaceDir) {
        lines.push(`🧰 Workspace: ${context.workspaceDir}`);
      }
      if (context.currentThinkingLevel) {
        lines.push(`🧠 当前推理强度: ${context.currentThinkingLevel}`);
      }
      if (typeof context.streamingEnabled === "boolean") {
        lines.push(`🌊 流式回复: ${context.streamingEnabled ? "on" : "off"}`);
      }
      return lines.join("\n");
    }
    case "model": {
      const argText = normalized.args.trim().toLowerCase();
      if (!argText || argText === "status" || argText === "list" || context.availableModels) {
        return formatModelConfigReply(context);
      }

      const slot = context.modelRouteSlot ?? "heavy";
      const lines = [`✅ 已设置${formatModelRouteSlotLabel(slot)}模型: ${formatModelPreference(context.modelRouting?.[`${slot}Model`] ?? undefined)}`];
      if (slot === "heavy" && context.previousModel && context.previousModel !== context.currentModel) {
        lines.push(`上一个模型: ${context.previousModel}`);
      }
      lines.push("", "查看模型配置和可用模型：/model");
      return lines.join("\n");
    }
    case "route": {
      const argText = normalized.args.trim().toLowerCase();
      if (argText === "on" || argText === "off") {
        const lines = [
          `✅ 模型路由已${context.routeEnabled ? "开启" : "关闭"}`,
          ...formatModelRoutingLines(context.modelRouting, context.currentModel),
        ];
        return lines.join("\n");
      }
      return [
        `🧭 模型路由: ${context.modelRouting?.enabled ? "on" : "off"}`,
        ...formatModelRoutingLines(context.modelRouting, context.currentModel),
        "",
        "开启：/route on",
        "关闭：/route off",
      ].join("\n");
    }
    case "context":
      return formatContextReply(context.contextFiles ?? []);
    case "skills":
      return formatSkillsReply(context.skills ?? []);
    case "sessions":
      return formatSessionsReply(context.sessions ?? [], {
        page: context.sessionsPage ?? 1,
        totalPages: context.sessionsTotalPages ?? 1,
        totalCount: context.sessionsTotalCount ?? (context.sessions?.length ?? 0),
      });
    case "skillstat":
      return formatSkillStatsReply(context.skillUsage ?? [], {
        page: context.skillUsagePage ?? 1,
        totalPages: context.skillUsageTotalPages ?? 1,
        totalCount: context.skillUsageTotalCount ?? (context.skillUsage?.length ?? 0),
      });
    case "resume":
      return formatSessionCommandReply(`✅ 已切换到会话: ${context.sessionId ?? "unknown"}`, context.currentModel);
    case "settings": {
      const argText = normalized.args.trim();
      if (!argText) {
        const lines = [
          "⚙️ 当前设置",
          `🧠 think: ${context.currentThinkingLevel ?? "off"}`,
          `🌊 stream: ${typeof context.streamingEnabled === "boolean" ? (context.streamingEnabled ? "on" : "off") : "off"}`,
          `🧠 memory: ${context.memoryEnabled === false ? "off" : "on"}`,
          "",
          "用法：",
          "/settings think off|minimal|low|medium|high|xhigh|max",
          "/settings stream on|off",
          "/settings memory on|off",
        ];
        return lines.join("\n");
      }

      if (context.requestedThinkingLevel) {
        const lines = [
          "✅ 已保存设置",
          `🧠 目标 think: ${context.requestedThinkingLevel}`,
          `🧠 当前模型实际生效: ${context.effectiveThinkingLevel ?? context.currentThinkingLevel ?? context.requestedThinkingLevel}`,
        ];
        if (context.currentModel) {
          lines.push(`🤖 当前模型: ${context.currentModel}`);
        }
        return lines.join("\n");
      }

      if (typeof context.streamingEnabled === "boolean") {
        return `✅ 已保存设置\n🌊 stream: ${context.streamingEnabled ? "on" : "off"}`;
      }

      return "⚙️ 设置已更新。";
    }
    case "tools":
      return formatToolsReply(context.tools ?? []);
    case "toolcalls":
      return formatToolCallsReply(
        context.toolCallsDisplayMode ?? "off",
        Boolean(normalized.args.trim()),
        context.toolCallsVisibleCount ?? 5,
      );
    case "skill-folder":
      return formatSkillFolderReply(context.globalAgentsSkillsEnabled === true, Boolean(normalized.args.trim()));
    case "stop":
      return STOP_MESSAGE;
    case "next":
      return "用法：/next <要排到当前任务后处理的内容>";
    case "restart":
      return RESTART_MESSAGE;
    case "stt":
    case "stream":
    case "reaction":
      return "";
    default:
      return "";
  }
}

function formatSkillFolderReply(enabled: boolean, updated: boolean): string {
  const status = enabled ? "已开启" : "已关闭";
  if (updated) {
    return `✅ ${status} ~/.agents/skills 目录\n新会话生效。`;
  }

  return [
    `📁 ~/.agents/skills 目录：${status}`,
    "",
    "开启：/skill-folder on",
    "关闭：/skill-folder off",
    "修改后新会话生效。",
  ].join("\n");
}

function formatToolCallsReply(
  mode: ToolCallsDisplayMode,
  updated: boolean,
  visibleCount: number = 5,
): string {
  const current = [`当前模式：${formatToolCallsMode(mode)}`, `显示数量：最近 ${visibleCount} 次调用`];
  if (updated) {
    return `✅ 已更新工具调用展示\n${current.join("\n")}`;
  }
  return [
    "🛠️ 工具调用展示",
    ...current,
    "",
    "关闭：/toolcalls off",
    "只显示工具名：/toolcalls name",
    "聚焦展示：/toolcalls focus",
    "显示详情：/toolcalls full",
    "显示数量：/toolcalls count <1-20>",
  ].join("\n");
}

function formatToolCallsMode(mode: ToolCallsDisplayMode): string {
  switch (mode) {
    case "off":
      return "关闭";
    case "name":
      return "只显示工具名";
    case "focus":
      return "聚焦展示";
    case "full":
      return "显示详情";
  }
}

export function formatUnsupportedSlashCommand(rawText: string): string {
  const rawName = parseSlashCommandName(rawText);
  return `暂不支持命令：/${rawName}\n\n当前支持：${BRIDGE_COMMANDS.map((command) => `/${command}`).join(" ")}`;
}

function formatAvailableModelLine(model: Pick<AvailableModelInfo, "order" | "id" | "label" | "name">): string {
  const suffix = model.name && model.name !== model.id ? ` · ${model.name}` : "";
  return `${model.order}. ${model.label}${suffix}`;
}

function formatModelConfigReply(context: BridgeCommandContext): string {
  const lines = [
    "🤖 模型配置",
    ...formatModelRoutingLines(context.modelRouting, context.currentModel),
  ];
  if (context.availableModels) {
    lines.push("", ...formatAvailableModelsLines(context));
  } else if (typeof context.availableModelCount === "number") {
    lines.push(`✅ 当前可用模型: ${context.availableModelCount} 个`);
  }
  lines.push(
    "",
    "打开切换卡片：/model",
    "查看文本列表：/model list",
    "切换主模型：/model <序号、关键词或provider/model>",
    "设置槽位：/model router|light|heavy <序号或provider/model>",
    "按 provider 查看：/model <provider>",
    "路由：/route on 或 /route off",
  );
  return lines.join("\n");
}

function formatAvailableModelsLines(context: BridgeCommandContext): string[] {
  const models = context.availableModels ?? [];
  const provider = context.requestedProvider?.trim();

  if (models.length === 0) {
    if (provider) {
      return [`provider ${provider} 下面没有当前可用模型。`];
    }
    return ["当前环境里没有可用模型，请先检查 API Key 或 OAuth 配置。"];
  }

  return [
    provider
      ? `📚 当前可用模型（${provider}，${models.length} 个）`
      : `📚 当前可用模型（${models.length} 个）`,
    "只显示当前环境真的能用的模型。",
    "序号跟总列表一致，可直接用 /model <序号> 切换。",
    "",
    ...models.map(formatAvailableModelLine),
  ];
}

function formatModelRoutingLines(modelRouting?: ModelRoutingConfig, currentModel?: string): string[] {
  return [
    `route: ${modelRouting?.enabled ? "on" : "off"}`,
    `router: ${formatModelPreference(modelRouting?.routerModel)}`,
    `light: ${formatModelPreference(modelRouting?.lightModel)}`,
    `heavy: ${formatModelPreference(modelRouting?.heavyModel)}`,
    `current: ${currentModel ?? "未知"}`,
  ];
}

function formatModelRouteSlotLabel(slot: ModelRouteSlot): string {
  switch (slot) {
    case "router":
      return "路由";
    case "light":
      return "轻量";
    case "heavy":
      return "重型";
  }
}

function formatModelPreference(preference?: { provider: string; id: string }): string {
  if (!preference?.provider || !preference.id) {
    return "未设置";
  }
  return `${preference.provider}/${preference.id}`;
}

function formatSessionCommandReply(message: string, currentModel?: string): string {
  if (!currentModel) {
    return message;
  }
  return `${message}\n🤖 当前模型: ${currentModel}`;
}

function formatToolStatus(tool: BridgeToolStatus | undefined): string {
  return tool ? `${tool.enabled ? "✅" : "❌"} ${tool.name}` : "";
}

function formatToolsReply(tools: BridgeToolStatus[]): string {
  if (tools.length === 0) {
    return "当前 session 里没有可配置的 tools。";
  }

  const enabledCount = tools.filter((tool) => tool.enabled).length;
  const toolRows = Array.from({ length: Math.ceil(tools.length / 2) }, (_, index) => {
    const left = tools[index];
    const right = tools[index + Math.ceil(tools.length / 2)];
    return `| ${formatToolStatus(left)} | ${formatToolStatus(right)} |`;
  });
  return [
    `🧰 当前 tools（${enabledCount}/${tools.length} 已启用）`,
    "| 工具 | 工具 |",
    "| --- | --- |",
    ...toolRows,
    "",
    "打开管理：/tools edit",
    "启用：/tools on <tool...>",
    "禁用：/tools off <tool...>",
    "设为指定集合：/tools set <tool...>",
    "恢复默认：/tools reset",
  ].join("\n");
}

function formatSessionsReply(
  sessions: BridgeListedSession[],
  meta: {
    page: number;
    totalPages: number;
    totalCount: number;
  },
): string {
  if (meta.totalCount === 0) {
    return "当前还没有可恢复的历史会话。";
  }

  return [
    `📚 最近会话（第 ${meta.page}/${meta.totalPages} 页，共 ${meta.totalCount} 个）`,
    "用 /resume <序号> 切换。翻页：/sessions -n <页码>。",
    "",
    "| 序号 | 会话 | 消息 | 时间 |",
    "| --- | --- | --- | --- |",
    ...formatSessionRows(sessions),
  ].join("\n");
}

function formatSessionRows(sessions: BridgeListedSession[]): string[] {
  return sessions.map((session) => {
    const title = escapeMarkdownTableCell(getSessionDisplayTitle(session));
    const messageCount = Math.max(0, session.messageCount);
    const ageLabel = formatSessionAge(session.updatedAt);
    return `| ${session.order} | ${title} | ${messageCount} | ${ageLabel} |`;
  });
}

function formatSkillStatsReply(
  records: BridgeSkillUsageRecord[],
  meta: {
    page: number;
    totalPages: number;
    totalCount: number;
  },
): string {
  if (meta.totalCount === 0) {
    return "当前还没有 skill 使用统计。";
  }

  return [
    `📊 Skill 使用统计（第 ${meta.page}/${meta.totalPages} 页，共 ${meta.totalCount} 个）`,
    "翻页：/skillstat -n <页码>。清空：/skillstat reset。",
    "",
    "| 序号 | Skill | 次数 | 最近使用 |",
    "| --- | --- | --- | --- |",
    ...formatSkillUsageRows(records, meta.page),
  ].join("\n");
}

const SKILL_STATS_PAGE_SIZE = 10;

function formatSkillUsageRows(records: BridgeSkillUsageRecord[], page: number): string[] {
  const startOrder = (page - 1) * SKILL_STATS_PAGE_SIZE;
  return records.map((record, index) => {
    const name = escapeMarkdownTableCell(record.name);
    const count = Math.max(0, record.count);
    const ageLabel = formatSessionAge(record.lastUsedAt);
    return `| ${startOrder + index + 1} | ${name} | ${count} | ${ageLabel} |`;
  });
}

function getSessionDisplayTitle(session: BridgeListedSession): string {
  const source = session.name?.trim() || session.firstMessage?.trim() || session.sessionId;
  const normalized = source.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
  return normalized || session.sessionId;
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

function escapeMarkdownTableCell(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
}

function formatContextReply(contextFiles: BridgeContextFile[]): string {
  const lines = ["[Context]"];
  if (contextFiles.length === 0) {
    lines.push("  (none)");
    return lines.join("\n");
  }

  lines.push(...contextFiles.map((file) => `  ${formatDisplayPath(file.path)}`));
  return lines.join("\n");
}

function formatSkillsReply(skills: BridgeSkillInfo[]): string {
  const lines = ["[Skills]"];
  if (skills.length === 0) {
    lines.push("  (none)");
    return lines.join("\n");
  }

  const groupedSkills = groupSkillsByScope(skills);
  for (const [scope, items] of groupedSkills) {
    lines.push(`  ${scope}`);
    lines.push(...items.map((skill) => `    ${formatSkillDirectoryPath(skill.filePath)}`));
  }
  return lines.join("\n");
}

function formatSkillDirectoryPath(filePath: string): string {
  const normalizedPath = filePath.replace(/\\/g, "/");
  if (normalizedPath.endsWith("/SKILL.md")) {
    return formatDisplayPath(normalizedPath.slice(0, -"/SKILL.md".length));
  }
  return formatDisplayPath(filePath);
}

function groupSkillsByScope(skills: BridgeSkillInfo[]): Array<[string, BridgeSkillInfo[]]> {
  const scopeOrder = new Map([
    ["user", 0],
    ["project", 1],
    ["temporary", 2],
  ]);
  const grouped = new Map<string, BridgeSkillInfo[]>();

  for (const skill of skills) {
    const scope = skill.scope?.trim() || "unknown";
    const items = grouped.get(scope) ?? [];
    items.push(skill);
    grouped.set(scope, items);
  }

  return Array.from(grouped.entries()).sort(([left], [right]) => {
    const leftOrder = scopeOrder.get(left) ?? Number.MAX_SAFE_INTEGER;
    const rightOrder = scopeOrder.get(right) ?? Number.MAX_SAFE_INTEGER;
    if (leftOrder !== rightOrder) {
      return leftOrder - rightOrder;
    }
    return left.localeCompare(right);
  });
}

function formatDisplayPath(filePath: string): string {
  const normalizedPath = filePath.replace(/\\/g, "/");
  const normalizedHome = homedir().replace(/\\/g, "/");
  let result: string;
  if (normalizedPath === normalizedHome) {
    result = "~";
  } else if (normalizedPath.startsWith(`${normalizedHome}/`)) {
    result = `~${normalizedPath.slice(normalizedHome.length)}`;
  } else {
    result = normalizedPath;
  }
  // 缩写工作区目录名: ou_f63b0f6d9b91dca7dc09eca00b02c8af → ou_f63b*
  result = result.replace(/\/ou_([a-f0-9]{4})[a-f0-9]{24,}(\/|$)/g, "/ou_$1*$2");
  return result;
}

function parseSlashCommandName(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith("/")) {
    return "unknown";
  }

  const body = trimmed.slice(1).trim();
  return body.split(/\s+/, 1)[0] || "unknown";
}
