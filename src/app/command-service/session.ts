import { createP2PConversationTarget, type ConversationTarget } from "../../conversation.js";
import type { MemoryChangesConfirmer } from "../../feishu/memory-confirmation.js";
import {
  buildFeishuSessionSwitchCardContent,
  buildFeishuSessionSwitchCardResponse,
  type FeishuSessionSwitchCardAction,
  type FeishuSessionSwitchCardCallbackResponse,
} from "../../feishu/session-switch-card.js";
import {
  MEMORY_MIN_USER_TEXT_CHARS,
  MemoryModelUnavailableError,
  MemoryExtractionError,
  type MemoryChange,
  type MemoryPersistenceResult,
  type MemoryService,
} from "../../pi/memory.js";
import type { ListedSession } from "../../pi/sessions.js";
import type { SkillStatsStore } from "../../pi/skill-stats.js";
import type { MemorySettingsStore } from "../../storage/memory-settings.js";
import type { UserIdentity } from "../../types.js";
import { handleBridgeCommand, type BridgeCommand } from "../commands.js";
import { logger } from "../logger.js";
import {
  getCurrentModelLabel,
  getCurrentThinkingLevel,
  getLoadedContextFiles,
  getLoadedSkills,
  normalizeModelPreference,
} from "./helpers.js";
import { parsePageArg } from "./parsers.js";
import { appendRecentHistory } from "./replies.js";
import type { CommandReplySender, CommandSessionState, TargetStateAccess } from "./types.js";

interface SessionCommandHandlersDeps extends TargetStateAccess {
  skillStatsPageSize: number;
  getStreamingEnabled(): boolean;
  createSession(identity: UserIdentity, conversationTarget?: ConversationTarget): Promise<CommandSessionState>;
  listTargetSessions(identity: UserIdentity, conversationTarget?: ConversationTarget): Promise<ListedSession[]>;
  resumeTargetSession(
    identity: UserIdentity,
    conversationTarget: ConversationTarget | undefined,
    ref: string,
  ): Promise<CommandSessionState>;
  getWorkspaceDir(identity: UserIdentity, conversationTarget?: ConversationTarget): string;
  isConversationLocked(identity: UserIdentity, conversationTarget?: ConversationTarget): boolean;
  sendInteractiveCard?: (
    identity: UserIdentity,
    conversationTarget: ConversationTarget | undefined,
    content: Record<string, unknown>,
  ) => Promise<string | null>;
  canSwitchSession?: (
    identity: UserIdentity,
    conversationTarget: ConversationTarget,
  ) => Promise<boolean>;
  memoryService?: Pick<MemoryService, "countVisibleUserTextChars" | "isRetryableError" | "extractAndPersist">;
  memorySettingsStore?: Pick<MemorySettingsStore, "readMemorySettings">;
  confirmMemoryChanges?: MemoryChangesConfirmer;
  skillStatsStore?: Pick<SkillStatsStore, "listSkillUsage" | "reset">;
  sendTextReply: CommandReplySender;
  sendCommandReply: CommandReplySender;
}

export function createSessionCommandHandlers(deps: SessionCommandHandlersDeps) {
  async function handleNewOrResetCommand(
    identity: UserIdentity,
    command: BridgeCommand,
    conversationTarget?: ConversationTarget,
  ): Promise<void> {
    if (deps.isConversationLocked(identity, conversationTarget)) {
      await deps.sendTextReply(identity, conversationTarget, "当前还有任务在跑，等这条回复结束后再新建会话。");
      return;
    }

    if (command.name === "new" && deps.memoryService && deps.memorySettingsStore) {
      const oldSessionState = await deps.getActiveSession(identity, conversationTarget);
      const userTextChars = deps.memoryService.countVisibleUserTextChars(oldSessionState.piSession);
      if (userTextChars >= MEMORY_MIN_USER_TEXT_CHARS) {
        const settings = await deps.memorySettingsStore.readMemorySettings();
        if (!settings) {
          await deps.sendTextReply(
            identity,
            conversationTarget,
            "尚未配置记忆模型。请由 Super Admin 在机器人私聊中执行 /model memory <序号或provider/model> 后重试。",
          );
          return;
        }
        if (settings.enabled && !settings.model) {
          await deps.sendTextReply(
            identity,
            conversationTarget,
            "尚未配置记忆模型。请由 Super Admin 在机器人私聊中执行 /model memory <序号或provider/model> 后重试。",
          );
          return;
        }
        // settings.enabled === false 时跨会话记忆提取已全局关闭，直接新建会话
        if (settings.enabled) {
          let memoryResult: MemoryPersistenceResult | undefined;
          let lastError: unknown;
          let extractionNoticeSent = false;
          for (let attempt = 1; attempt <= 2; attempt += 1) {
            try {
              const result = await deps.memoryService.extractAndPersist({
                session: oldSessionState.piSession,
                workspaceDir: deps.getWorkspaceDir(identity, conversationTarget),
                target: conversationTarget,
                modelPreference: settings.model!,
                fallbackPreference: normalizeModelPreference(oldSessionState.piSession.model),
                sessionId: oldSessionState.activeSessionId,
                onExtractionStart: async () => {
                  if (extractionNoticeSent) return;
                  await deps.sendTextReply(identity, conversationTarget, "提炼记忆中…");
                  extractionNoticeSent = true;
                },
                confirmChanges: async (changes) => {
                  if (!deps.confirmMemoryChanges) throw new Error("MEMORY_CONFIRMATION_UNAVAILABLE");
                  return deps.confirmMemoryChanges({ identity, conversationTarget, changes });
                },
              });
              memoryResult = result;
              break;
            } catch (error) {
              lastError = error;
              logger.warn("持久化记忆提炼失败", {
                attempt,
                scopeKind: conversationTarget?.kind ?? "p2p",
                error: String(error),
              });
              // 缺模型、缺鉴权属于确定性配置错误，重试只会重复同一条日志
              if (!deps.memoryService.isRetryableError(error)) {
                break;
              }
            }
          }
          const reply = !memoryResult
            ? formatMemoryFailureReply(lastError)
            : memoryResult.status === "changed"
              ? formatMemoryChangeReply(memoryResult.changes)
              : memoryResult.status === "skipped"
                ? memoryResult.reason
                : `记忆未更新：${memoryResult.reason.trim() || "没有需要新增或修改的长期记忆。"}`;
          await deps.sendTextReply(identity, conversationTarget, reply);
        }
      }
    }

    const sessionState = await deps.createSession(identity, conversationTarget);
    const reply = handleBridgeCommand(command, {
      openId: identity.openId,
      sessionId: sessionState.activeSessionId,
      workspaceDir: deps.getWorkspaceDir(identity, conversationTarget),
      currentModel: getCurrentModelLabel(sessionState.piSession),
    });
    await deps.sendCommandReply(identity, conversationTarget, reply);
  }

  async function handleStatusCommand(
    identity: UserIdentity,
    command: BridgeCommand,
    conversationTarget?: ConversationTarget,
  ): Promise<void> {
    const sessionState = await deps.getActiveSession(identity, conversationTarget);
    const userState = await deps.readTargetState(identity, conversationTarget);
    const reply = handleBridgeCommand(command, {
      openId: identity.openId,
      sessionId: sessionState.activeSessionId,
      createdAt: userState?.createdAt,
      piSessionFile: userState?.piSessionFile,
      workspaceDir: deps.getWorkspaceDir(identity, conversationTarget),
      currentModel: getCurrentModelLabel(sessionState.piSession),
      currentThinkingLevel: getCurrentThinkingLevel(sessionState.piSession),
      streamingEnabled: userState?.streamingEnabled ?? deps.getStreamingEnabled(),
    });
    await deps.sendCommandReply(identity, conversationTarget, reply);
  }

  async function handleContextOrSkillsCommand(
    identity: UserIdentity,
    command: BridgeCommand,
    conversationTarget?: ConversationTarget,
  ): Promise<void> {
    const sessionState = await deps.getActiveSession(identity, conversationTarget);
    const reply = handleBridgeCommand(command, {
      openId: identity.openId,
      contextFiles: getLoadedContextFiles(sessionState.piSession),
      skills: getLoadedSkills(sessionState.piSession),
    });
    await deps.sendCommandReply(identity, conversationTarget, reply);
  }

  async function openSessionSwitchPanel(
    identity: UserIdentity,
    conversationTarget?: ConversationTarget,
  ): Promise<void> {
    const resolvedTarget = conversationTarget ?? createP2PConversationTarget(identity.openId)!;
    const sessions = await deps.listTargetSessions(identity, conversationTarget);
    if (sessions.length === 0) {
      await deps.sendTextReply(identity, conversationTarget, "当前还没有可恢复的历史会话。");
      return;
    }

    if (!deps.sendInteractiveCard) {
      await deps.sendTextReply(identity, conversationTarget, "当前环境不支持会话切换卡片。");
      return;
    }

    const card = buildFeishuSessionSwitchCardContent({
      conversationTarget: resolvedTarget,
      sessions,
    });
    const messageId = await deps.sendInteractiveCard(identity, conversationTarget, card);
    if (!messageId) {
      await deps.sendTextReply(identity, conversationTarget, "会话切换卡片发送失败，请稍后重试。");
    }
  }

  async function handleSessionsCommand(
    identity: UserIdentity,
    _command: BridgeCommand,
    conversationTarget?: ConversationTarget,
  ): Promise<void> {
    await openSessionSwitchPanel(identity, conversationTarget);
  }

  async function handleResumeCommand(
    identity: UserIdentity,
    _command: BridgeCommand,
    conversationTarget?: ConversationTarget,
  ): Promise<void> {
    await openSessionSwitchPanel(identity, conversationTarget);
  }

  async function handleSessionSwitchCardAction(
    action: FeishuSessionSwitchCardAction,
  ): Promise<FeishuSessionSwitchCardCallbackResponse> {
    const identity: UserIdentity = { openId: action.openId };
    const target = action.conversationTarget;

    if (deps.canSwitchSession && !await deps.canSwitchSession(identity, target)) {
      return buildFeishuSessionSwitchCardResponse("warning", "只有群主或管理员可以切换群聊会话。");
    }

    if (deps.isConversationLocked(identity, target)) {
      return buildFeishuSessionSwitchCardResponse("warning", "当前还有任务在跑，等这条回复结束后再切会话。");
    }

    const currentSessions = await deps.listTargetSessions(identity, target);
    const matchedSession = currentSessions.find((session) => session.sessionId === action.sessionId);
    if (!matchedSession) {
      return buildFeishuSessionSwitchCardResponse("warning", "这个会话不存在或已被移除，请重新打开列表。");
    }

    if (matchedSession.isActive) {
      const updatedCard = buildFeishuSessionSwitchCardContent({
        conversationTarget: target,
        sessions: currentSessions,
      });
      return buildFeishuSessionSwitchCardResponse("info", "当前已经在这个会话中。", updatedCard);
    }

    let sessionState: CommandSessionState;
    try {
      sessionState = await deps.resumeTargetSession(identity, target, action.sessionId);
    } catch (error) {
      const code = error instanceof Error ? error.message : String(error);
      if (code === "RESUME_SESSION_NOT_FOUND") {
        return buildFeishuSessionSwitchCardResponse("warning", "这个会话不存在或已被移除，请重新打开列表。");
      }
      throw error;
    }

    const updatedSessions = await deps.listTargetSessions(identity, target);
    const updatedCard = buildFeishuSessionSwitchCardContent({
      conversationTarget: target,
      sessions: updatedSessions,
    });

    const baseReply = handleBridgeCommand({ name: "resume", args: "" }, {
      openId: identity.openId,
      sessionId: sessionState.activeSessionId,
      currentModel: getCurrentModelLabel(sessionState.piSession),
    });
    const reply = appendRecentHistory(baseReply, sessionState.piSession);
    void deps.sendCommandReply(identity, target, reply).catch((err) => {
      logger.warn("会话切换后发送历史摘要失败", {
        openId: identity.openId,
        sessionId: sessionState.activeSessionId,
        error: String(err),
      });
    });

    return buildFeishuSessionSwitchCardResponse("success", "已切换会话", updatedCard);
  }

  async function handleSkillStatCommand(
    identity: UserIdentity,
    command: BridgeCommand,
    conversationTarget?: ConversationTarget,
  ): Promise<void> {
    if (!deps.skillStatsStore) {
      await deps.sendTextReply(identity, conversationTarget, "当前没有启用 skill 使用统计。");
      return;
    }

    const argText = command.args.trim();
    if (argText.toLowerCase() === "reset") {
      await deps.skillStatsStore.reset();
      await deps.sendTextReply(identity, conversationTarget, "✅ 已清空 skill 使用统计。");
      return;
    }

    const pageResult = parsePageArg(argText, {
      commandName: "skillstat",
      extraUsage: " 或 /skillstat reset",
    });
    if (pageResult.error) {
      await deps.sendTextReply(identity, conversationTarget, pageResult.error);
      return;
    }

    const page = pageResult.page;
    if (page === undefined) {
      await deps.sendTextReply(identity, conversationTarget, "页码解析失败。");
      return;
    }

    const records = await deps.skillStatsStore.listSkillUsage();
    const totalCount = records.length;
    const totalPages = Math.max(1, Math.ceil(totalCount / deps.skillStatsPageSize));
    if (totalCount > 0 && page > totalPages) {
      await deps.sendTextReply(
        identity,
        conversationTarget,
        `页码超出范围，目前只有 ${totalPages} 页。\n\n用 /skillstat 看第一页，或用 /skillstat -n <页码> 翻页。`,
      );
      return;
    }

    const startIndex = (page - 1) * deps.skillStatsPageSize;
    const reply = handleBridgeCommand(command, {
      openId: identity.openId,
      skillUsage: records.slice(startIndex, startIndex + deps.skillStatsPageSize),
      skillUsagePage: page,
      skillUsageTotalPages: totalPages,
      skillUsageTotalCount: totalCount,
    });
    await deps.sendCommandReply(identity, conversationTarget, reply);
  }

  return {
    openSessionSwitchPanel,
    handleSessionSwitchCardAction,
    handleNewOrResetCommand,
    handleStatusCommand,
    handleContextOrSkillsCommand,
    handleSessionsCommand,
    handleResumeCommand,
    handleSkillStatCommand,
  };
}

function formatMemoryFailureReply(error: unknown): string {
  let reason: string;
  const cause = error instanceof MemoryExtractionError ? error.cause : error;
  const message = cause instanceof Error ? cause.message : String(cause);
  if (error instanceof MemoryModelUnavailableError) {
    reason = "记忆模型与当前会话模型均不可用，请检查模型配置或鉴权。";
  } else if (message === "MEMORY_VIEW_SYNC_FAILED") {
    return "记忆已写入 JSON，但阅读视图生成失败；请查看网关日志。";
  } else if (message === "MEMORY_BASELINE_CHANGED") {
    reason = "确认期间记忆已变化，本次未覆盖新内容。";
  } else if (message.startsWith("MEMORY_CONFIRMATION_")) {
    reason = "无法完成记忆确认，本次未写入。";
  } else if (message === "SENSITIVE_MEMORY_CONTENT") {
    reason = "内容包含疑似敏感信息，已阻止写入。";
  } else if (message.startsWith("INVALID_MEMORY_")) {
    reason = "模型返回的记忆格式不符合要求。";
  } else if (cause && typeof cause === "object" && "code" in cause
    && ["ENOENT", "EACCES", "EPERM", "ENOSPC", "EROFS"].includes(String(cause.code))) {
    reason = "记忆文件写入失败，原有记忆未改动。";
  } else if (cause instanceof Error && ["TimeoutError", "AbortError"].includes(cause.name)) {
    reason = "记忆模型请求超时或被中止。";
  } else {
    reason = "记忆提取失败，请查看网关日志。";
  }
  return `记忆未保存：${reason}`;
}

function formatMemoryChangeReply(changes: MemoryChange[]): string {
  return [
    `已保存 ${changes.length} 条记忆：`,
    ...changes.map((change) => `• ${change.kind === "added" ? "" : `${formatMemoryChangeKind(change.kind)}：`}${change.text}`),
  ].join("\n");
}

function formatMemoryChangeKind(kind: MemoryChange["kind"]): string {
  if (kind === "added") return "新增";
  if (kind === "updated") return "更新";
  return "删除";
}
