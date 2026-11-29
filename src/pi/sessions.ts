import type { AgentSession, SessionInfo } from "@mariozechner/pi-coding-agent";
import type { Model } from "@mariozechner/pi-ai";
import type { PiRuntime, PiSessionResourceOptions } from "./runtime.js";
import { createPiSession, continueRecentPiSession, openPiSession, listPiSessions, getModelRegistry } from "./runtime.js";
import {
  getDataDir,
  readUserState,
  writeUserState,
  createUserState,
  touchUserState,
  userSessionsDir,
  type UserStateStore,
} from "../storage/users.js";
import {
  createConversationStateStore,
  type ConversationStateStore,
} from "../storage/conversations.js";
import { logger } from "../app/logger.js";
import { enforceHostMachineToolAccess } from "../app/tool-access.js";
import { ensureConversationWorkspace, ensureUserWorkspace, type WorkspaceService } from "./workspace.js";
import {
  bindSessionIdentity,
  bindWorkspaceIdentity,
  clearWorkspaceIdentities,
} from "./workspace-identity.js";
import type { ModelPreference, ThinkingLevel, UserIdentity, UserState } from "../types.js";
import type { ConversationTarget } from "../conversation.js";
import { getConversationTargetKey } from "../conversation.js";

type SessionLike = AgentSession & { dispose(): void };

interface SessionResult {
  activeSessionId: string;
  piSession: SessionLike;
}

const GROUP_CHAT_CONTEXT_ENTRY_TYPE = "feishu-group-chat-context";
const GROUP_CHAT_CONTEXT_MESSAGE =
  "这是一个飞书群聊。不同消息可能来自不同群成员；每条用户消息前会标明发言人。回复会自动发送回当前群聊，直接回应当前发言人即可。";
const GATEWAY_DEFAULT_ENABLED_TOOL_NAMES = [
  "tts_synthesize",
  "firecrawl_search",
  "firecrawl_scrape",
  "exa_search",
  "serper_search",
  "webclaw",
];
/** 仅在私聊作用域默认开启的工具；群聊/话题默认关闭但可通过 /tools 手动开启 */
const P2P_DEFAULT_ENABLED_TOOL_NAMES = [
  "session_search",
  "session_read",
];
const P2P_DEFAULT_ENABLED_TOOL_NAME_SET = new Set(P2P_DEFAULT_ENABLED_TOOL_NAMES);

type DefaultToolScopeKind = "p2p" | "group";

interface CachedSessionDefaultTools {
  /** 首次接触 session 时捕获的基础默认工具基线（未按私聊/群聊裁剪） */
  baseTools: string[];
  /** 最近一次为该 session 应用的作用域类型 */
  lastScopeKind: DefaultToolScopeKind;
  /** 按作用域隔离缓存的默认工具集合 */
  byScope: Partial<Record<DefaultToolScopeKind, string[]>>;
}

const defaultToolNamesBySession = new WeakMap<object, CachedSessionDefaultTools>();
const groupChatContextBySession = new WeakSet<object>();

export interface ListedSession {
  order: number;
  sessionId: string;
  sessionFile: string;
  isActive: boolean;
  cwd?: string;
  name?: string;
  firstMessage?: string;
  messageCount: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface SessionService {
  getOrCreateActiveSession(identity: UserIdentity): Promise<SessionResult>;
  getOrCreateActiveSessionForTarget(identity: UserIdentity, target: ConversationTarget): Promise<SessionResult>;
  createNewSession(identity: UserIdentity): Promise<SessionResult>;
  createNewSessionForTarget(identity: UserIdentity, target: ConversationTarget): Promise<SessionResult>;
  listSessions(identity: UserIdentity): Promise<ListedSession[]>;
  listSessionsForTarget(identity: UserIdentity, target: ConversationTarget): Promise<ListedSession[]>;
  resumeSession(identity: UserIdentity, ref: string): Promise<SessionResult>;
  resumeSessionForTarget(identity: UserIdentity, target: ConversationTarget, ref: string): Promise<SessionResult>;
  readSessionState(identity: UserIdentity, target?: ConversationTarget): Promise<UserState | null>;
  writeSessionState(identity: UserIdentity, target: ConversationTarget | undefined, state: UserState): Promise<void>;
  touchSession(openId: string, messageId: string): Promise<void>;
  touchSessionForTarget(identity: UserIdentity, target: ConversationTarget, messageId: string): Promise<void>;
  disposeAllSessions(): void;
}

interface SessionServiceDeps {
  runtime: Pick<PiRuntime, "listPiSessions" | "continueRecentPiSession" | "openPiSession" | "getModelRegistry"> & {
    createPiSession(
      cwd: string,
      sessionDir?: string,
      model?: Model<any>,
      resourceOptions?: PiSessionResourceOptions,
    ): Promise<SessionLike>;
  };
  userStateStore: Pick<
    UserStateStore,
    "readUserState" | "writeUserState" | "createUserState" | "touchUserState" | "userSessionsDir"
  >;
  conversationStateStore?: Pick<
    ConversationStateStore,
    | "readConversationState"
    | "writeConversationState"
    | "createConversationState"
    | "touchConversationState"
    | "conversationSessionsDir"
  >;
  workspaceService: Pick<WorkspaceService, "ensureUserWorkspace" | "ensureConversationWorkspace">;
}

interface SessionScope {
  key: string;
  cacheKey: string;
  kind: ConversationTarget["kind"];
  readState(): Promise<UserState | null>;
  writeState(state: UserState): Promise<void>;
  createState(sessionId: string): Promise<UserState>;
  touchState(messageId: string): Promise<void>;
  sessionsDir(): string;
  ensureWorkspace(): Promise<string>;
}

export function createSessionService(deps: SessionServiceDeps): SessionService {
  /** 内存中缓存的 Pi session 实例（conversation key -> session） */
  const sessionCache = new Map<string, SessionLike>();

  async function ensureWorkspaceForIdentity(identity: UserIdentity): Promise<string> {
    const workspaceDir = await deps.workspaceService.ensureUserWorkspace(identity);
    bindWorkspaceIdentity(workspaceDir, identity);
    return workspaceDir;
  }

  async function ensureWorkspaceForTarget(identity: UserIdentity, target: ConversationTarget): Promise<string> {
    const workspaceDir = await deps.workspaceService.ensureConversationWorkspace(identity, target);
    bindWorkspaceIdentity(workspaceDir, identity, target);
    return workspaceDir;
  }

  async function createRuntimePiSession(
    workspaceDir: string,
    sessionDir: string,
    model: Model<any> | undefined,
    state?: Pick<UserState, "globalAgentsSkillsEnabled"> | null,
  ): Promise<SessionLike> {
    const resourceOptions = getSessionResourceOptions(state);
    return resourceOptions
      ? deps.runtime.createPiSession(workspaceDir, sessionDir, model, resourceOptions)
      : deps.runtime.createPiSession(workspaceDir, sessionDir, model);
  }

  async function continueRuntimePiSession(
    workspaceDir: string,
    sessionDir: string,
    state: Pick<UserState, "globalAgentsSkillsEnabled">,
  ): Promise<{ session: SessionLike; fallbackMessage?: string } | null> {
    const resourceOptions = getSessionResourceOptions(state);
    return resourceOptions
      ? deps.runtime.continueRecentPiSession(workspaceDir, sessionDir, resourceOptions)
      : deps.runtime.continueRecentPiSession(workspaceDir, sessionDir);
  }

  async function openRuntimePiSession(
    sessionFile: string,
    workspaceDir: string,
    state?: Pick<UserState, "globalAgentsSkillsEnabled"> | null,
  ): Promise<SessionLike> {
    const resourceOptions = getSessionResourceOptions(state);
    return resourceOptions
      ? deps.runtime.openPiSession(sessionFile, workspaceDir, resourceOptions)
      : deps.runtime.openPiSession(sessionFile, workspaceDir);
  }

  function resolveScope(identity: UserIdentity, target?: ConversationTarget): SessionScope {
    if (!target || target.kind === "p2p") {
      const openId = identity.openId;
      return {
        key: openId,
        cacheKey: openId,
        kind: "p2p",
        readState: () => deps.userStateStore.readUserState(openId),
        writeState: (state) => deps.userStateStore.writeUserState(openId, state),
        createState: (sessionId) => deps.userStateStore.createUserState(openId, sessionId),
        touchState: (messageId) => deps.userStateStore.touchUserState(openId, messageId),
        sessionsDir: () => deps.userStateStore.userSessionsDir(openId),
        ensureWorkspace: () => ensureWorkspaceForIdentity(identity),
      };
    }

    const conversationStateStore = deps.conversationStateStore;
    if (!conversationStateStore) {
      throw new Error("CONVERSATION_STATE_STORE_REQUIRED");
    }

    const conversationKey = getConversationTargetKey(target, identity.openId);
    return {
      key: conversationKey,
      cacheKey: conversationKey,
      kind: target.kind,
      readState: () => conversationStateStore.readConversationState(conversationKey),
      writeState: (state) => conversationStateStore.writeConversationState(conversationKey, state),
      createState: (sessionId) => conversationStateStore.createConversationState(conversationKey, sessionId),
      touchState: (messageId) => conversationStateStore.touchConversationState(conversationKey, messageId),
      sessionsDir: () => conversationStateStore.conversationSessionsDir(conversationKey),
      ensureWorkspace: () => ensureWorkspaceForTarget(identity, target),
    };
  }

  async function getOrCreateActiveSession(identity: UserIdentity): Promise<SessionResult> {
    return getOrCreateActiveSessionForTargetInternal(identity);
  }

  async function getOrCreateActiveSessionForTarget(
    identity: UserIdentity,
    target: ConversationTarget,
  ): Promise<SessionResult> {
    return getOrCreateActiveSessionForTargetInternal(identity, target);
  }

  async function getOrCreateActiveSessionForTargetInternal(
    identity: UserIdentity,
    target?: ConversationTarget,
  ): Promise<SessionResult> {
    const scope = resolveScope(identity, target);

    const cached = sessionCache.get(scope.cacheKey);
    if (cached) {
      if (!cached.isStreaming) {
        bindSessionIdentity(cached, identity, target);
      }
      ensureGroupChatContext(cached, scope);
      const state = await scope.readState();
      applySavedToolSelection(cached, state, identity, target);
      return {
        activeSessionId: state?.activeSessionId ?? "unknown",
        piSession: cached,
      };
    }

    const state = await scope.readState();
    if (state?.activeSessionId && state.piSessionFile) {
      try {
        const workspaceDir = await scope.ensureWorkspace();
        const session = await openRuntimePiSession(state.piSessionFile, workspaceDir, state);
        bindSessionIdentity(session, identity, target);
        applySavedToolSelection(session, state, identity, target);
        applyUserPreferences(session, state?.thinkingLevel);
        ensureGroupChatContext(session, scope);
        const activeSessionId = session.sessionId;
        sessionCache.set(scope.cacheKey, session);
        if (state.activeSessionId !== activeSessionId || state.piSessionFile !== session.sessionFile) {
          state.activeSessionId = activeSessionId;
          state.piSessionFile = session.sessionFile ?? undefined;
          state.updatedAt = new Date().toISOString();
          await scope.writeState(state);
        }
        logger.info("Pi session 从指定文件恢复", {
          sessionScope: scope.key,
          scopeKind: scope.kind,
          sessionId: activeSessionId,
          sessionFile: session.sessionFile ?? state.piSessionFile,
        });
        return { activeSessionId, piSession: session };
      } catch (err) {
        logger.warn("Pi session 指定文件恢复失败，尝试最近会话兜底", {
          sessionScope: scope.key,
          scopeKind: scope.kind,
          sessionFile: state.piSessionFile,
          error: String(err),
        });
      }
    }

    if (state?.activeSessionId) {
      try {
        const sessionDir = scope.sessionsDir();
        const workspaceDir = await scope.ensureWorkspace();
        const result = await continueRuntimePiSession(workspaceDir, sessionDir, state);
        if (result) {
          bindSessionIdentity(result.session, identity, target);
          applySavedToolSelection(result.session, state, identity, target);
          applyUserPreferences(result.session, state?.thinkingLevel);
          ensureGroupChatContext(result.session, scope);
          const activeSessionId = result.session.sessionId;
          sessionCache.set(scope.cacheKey, result.session);
          state.activeSessionId = activeSessionId;
          state.piSessionFile = result.session.sessionFile ?? undefined;
          await scope.writeState(state);
          logger.info("Pi session 从用户目录最近会话恢复", {
            sessionScope: scope.key,
            scopeKind: scope.kind,
            sessionId: activeSessionId,
            sessionFile: result.session.sessionFile,
          });
          return { activeSessionId, piSession: result.session };
        }
      } catch (err) {
        logger.warn("Pi session 用户目录恢复失败，将创建新 session", {
          sessionScope: scope.key,
          scopeKind: scope.kind,
          error: String(err),
        });
      }
    }

    return doCreateNewSession(identity, scope, target);
  }

  function resolvePreferredModel(preference?: ModelPreference): Model<any> | undefined {
    const provider = preference?.provider.trim();
    const id = preference?.id.trim();
    if (!provider || !id) {
      return undefined;
    }

    const model = deps.runtime.getModelRegistry().find(provider, id);
    if (!model || !deps.runtime.getModelRegistry().hasConfiguredAuth(model)) {
      logger.warn("会话默认模型不可用，已退回 Pi 默认模型", { provider, id });
      return undefined;
    }

    return model;
  }

  async function createNewSession(identity: UserIdentity): Promise<SessionResult> {
    return createNewSessionForTargetInternal(identity);
  }

  async function createNewSessionForTarget(
    identity: UserIdentity,
    target: ConversationTarget,
  ): Promise<SessionResult> {
    return createNewSessionForTargetInternal(identity, target);
  }

  async function createNewSessionForTargetInternal(
    identity: UserIdentity,
    target?: ConversationTarget,
  ): Promise<SessionResult> {
    const scope = resolveScope(identity, target);
    disposeCachedSession(scope.cacheKey);
    return doCreateNewSession(identity, scope, target);
  }

  async function doCreateNewSession(
    identity: UserIdentity,
    scope: SessionScope,
    target?: ConversationTarget,
  ): Promise<SessionResult> {
    const sessionDir = scope.sessionsDir();
    const workspaceDir = await scope.ensureWorkspace();
    const existing = await scope.readState();
    const preferredModel = resolvePreferredModel(existing?.modelRouting?.heavyModel ?? existing?.modelPreference);
    const piSession = await createRuntimePiSession(workspaceDir, sessionDir, preferredModel, existing);
    bindSessionIdentity(piSession, identity, target);
    applySavedToolSelection(piSession, existing, identity, target);
    applyUserPreferences(piSession, existing?.thinkingLevel);
    ensureGroupChatContext(piSession, scope);
    const newSessionId = piSession.sessionId;
    if (existing) {
      existing.activeSessionId = newSessionId;
      existing.piSessionFile = piSession.sessionFile ?? undefined;
      existing.updatedAt = new Date().toISOString();
      existing.lastActiveAt = new Date().toISOString();
      await scope.writeState(existing);
    } else {
      const state = await scope.createState(newSessionId);
      state.piSessionFile = piSession.sessionFile ?? undefined;
      await scope.writeState(state);
    }

    sessionCache.set(scope.cacheKey, piSession);
    logger.info("新 session 已创建", {
      sessionScope: scope.key,
      scopeKind: scope.kind,
      openId: identity.openId,
      userId: identity.userId,
      sessionId: newSessionId,
      workspaceDir,
    });
    return { activeSessionId: newSessionId, piSession };
  }

  async function listSessions(identity: UserIdentity): Promise<ListedSession[]> {
    return listSessionsForTargetInternal(identity);
  }

  async function listSessionsForTarget(
    identity: UserIdentity,
    target: ConversationTarget,
  ): Promise<ListedSession[]> {
    return listSessionsForTargetInternal(identity, target);
  }

  async function listSessionsForTargetInternal(
    identity: UserIdentity,
    target?: ConversationTarget,
  ): Promise<ListedSession[]> {
    const scope = resolveScope(identity, target);
    const workspaceDir = await scope.ensureWorkspace();
    const sessionDir = scope.sessionsDir();
    const listed = await deps.runtime.listPiSessions(workspaceDir, sessionDir);
    const state = await scope.readState();

    return listed.map((session, index) => ({
      order: index + 1,
      sessionId: session.id,
      sessionFile: session.path,
      isActive: state?.activeSessionId === session.id || state?.piSessionFile === session.path,
      cwd: session.cwd || undefined,
      name: session.name || undefined,
      firstMessage: session.firstMessage || undefined,
      messageCount: session.messageCount,
      createdAt: session.created?.toISOString(),
      updatedAt: session.modified?.toISOString(),
    }));
  }

  async function resumeSession(identity: UserIdentity, ref: string): Promise<SessionResult> {
    return resumeSessionForTargetInternal(identity, undefined, ref);
  }

  async function resumeSessionForTarget(
    identity: UserIdentity,
    target: ConversationTarget,
    ref: string,
  ): Promise<SessionResult> {
    return resumeSessionForTargetInternal(identity, target, ref);
  }

  async function resumeSessionForTargetInternal(
    identity: UserIdentity,
    target: ConversationTarget | undefined,
    ref: string,
  ): Promise<SessionResult> {
    const scope = resolveScope(identity, target);
    const normalizedRef = ref.trim();
    if (!normalizedRef) {
      throw new Error("RESUME_REF_REQUIRED");
    }

    const sessions = await listSessionsForTargetInternal(identity, target);
    const targetSession = resolveTargetSession(sessions, normalizedRef);
    if (!targetSession) {
      throw new Error("RESUME_SESSION_NOT_FOUND");
    }

    const workspaceDir = await scope.ensureWorkspace();
    disposeCachedSession(scope.cacheKey);

    const state = await scope.readState();
    const piSession = await openRuntimePiSession(targetSession.sessionFile, workspaceDir, state);
    bindSessionIdentity(piSession, identity, target);
    applySavedToolSelection(piSession, state, identity, target);
    applyUserPreferences(piSession, state?.thinkingLevel);
    ensureGroupChatContext(piSession, scope);
    const activeSessionId = piSession.sessionId;
    sessionCache.set(scope.cacheKey, piSession);

    const now = new Date().toISOString();
    if (state) {
      state.activeSessionId = activeSessionId;
      state.piSessionFile = piSession.sessionFile ?? targetSession.sessionFile;
      state.updatedAt = now;
      state.lastActiveAt = now;
      await scope.writeState(state);
    } else {
      const created = await scope.createState(activeSessionId);
      created.piSessionFile = piSession.sessionFile ?? targetSession.sessionFile;
      created.updatedAt = now;
      created.lastActiveAt = now;
      await scope.writeState(created);
    }

    logger.info("Pi session 已切换到历史会话", {
      sessionScope: scope.key,
      scopeKind: scope.kind,
      sessionId: activeSessionId,
      sessionFile: piSession.sessionFile ?? targetSession.sessionFile,
    });
    return {
      activeSessionId,
      piSession,
    };
  }

  async function touchSession(openId: string, messageId: string): Promise<void> {
    await deps.userStateStore.touchUserState(openId, messageId);
  }

  async function readSessionState(identity: UserIdentity, target?: ConversationTarget): Promise<UserState | null> {
    const scope = resolveScope(identity, target);
    return scope.readState();
  }

  async function writeSessionState(
    identity: UserIdentity,
    target: ConversationTarget | undefined,
    state: UserState,
  ): Promise<void> {
    const scope = resolveScope(identity, target);
    await scope.writeState(state);
  }

  async function touchSessionForTarget(
    identity: UserIdentity,
    target: ConversationTarget,
    messageId: string,
  ): Promise<void> {
    const scope = resolveScope(identity, target);
    await scope.touchState(messageId);
  }

  function disposeCachedSession(cacheKey: string): void {
    const oldSession = sessionCache.get(cacheKey);
    if (!oldSession) {
      return;
    }

    try {
      oldSession.dispose();
    } catch {
      // 忽略 dispose 错误
    }
    sessionCache.delete(cacheKey);
  }

  function disposeAllSessions(): void {
    for (const [, session] of sessionCache) {
      try {
        session.dispose();
      } catch {
        // 忽略
      }
    }
    sessionCache.clear();
    clearWorkspaceIdentities();
    logger.info("所有 Pi session 已清理");
  }

  return {
    getOrCreateActiveSession,
    getOrCreateActiveSessionForTarget,
    createNewSession,
    createNewSessionForTarget,
    listSessions,
    listSessionsForTarget,
    resumeSession,
    resumeSessionForTarget,
    readSessionState,
    writeSessionState,
    touchSession,
    touchSessionForTarget,
    disposeAllSessions,
  };
}

type SessionThinkingLevel = Parameters<AgentSession["setThinkingLevel"]>[0];

function applyUserPreferences(
  session: Pick<AgentSession, "setThinkingLevel">,
  thinkingLevel?: ThinkingLevel,
): void {
  if (!thinkingLevel || typeof session.setThinkingLevel !== "function") {
    return;
  }

  // 兼容扩展 ThinkingLevel（含 "max"）与标准 SDK 类型定义，运行时由 SDK 内部 clamp 处理
  session.setThinkingLevel(thinkingLevel as SessionThinkingLevel);
}

function ensureGroupChatContext(
  session: Pick<AgentSession, "sessionManager">,
  scope: Pick<SessionScope, "kind">,
): void {
  if (scope.kind !== "group" && scope.kind !== "thread") {
    return;
  }
  if (groupChatContextBySession.has(session as object)) {
    return;
  }

  const sessionManager = session.sessionManager;
  if (typeof sessionManager?.appendCustomMessageEntry !== "function") {
    return;
  }

  if (
    typeof sessionManager.getBranch === "function"
    && sessionManager.getBranch().some((entry) => (
      entry.type === "custom_message"
      && entry.customType === GROUP_CHAT_CONTEXT_ENTRY_TYPE
    ))
  ) {
    groupChatContextBySession.add(session as object);
    return;
  }

  sessionManager.appendCustomMessageEntry(
    GROUP_CHAT_CONTEXT_ENTRY_TYPE,
    GROUP_CHAT_CONTEXT_MESSAGE,
    false,
    { scopeKind: scope.kind },
  );
  groupChatContextBySession.add(session as object);
}

function resolveTargetSession(sessions: ListedSession[], ref: string): ListedSession | null {
  if (/^\d+$/.test(ref)) {
    const order = Number(ref);
    return sessions.find((session) => session.order === order) ?? null;
  }

  const exact = sessions.find((session) => session.sessionId === ref);
  if (exact) {
    return exact;
  }

  const matches = sessions.filter((session) => session.sessionId.startsWith(ref));
  if (matches.length === 1) {
    return matches[0];
  }

  return null;
}

function getDefaultSessionService(): SessionService {
  return createSessionService({
    runtime: {
      createPiSession: (...args) => createPiSession(...args),
      listPiSessions: (...args) => listPiSessions(...args),
      continueRecentPiSession: (...args) => continueRecentPiSession(...args),
      openPiSession: (...args) => openPiSession(...args),
      getModelRegistry: () => getModelRegistry(),
    },
    userStateStore: {
      readUserState: (...args) => readUserState(...args),
      writeUserState: (...args) => writeUserState(...args),
      createUserState: (...args) => createUserState(...args),
      touchUserState: (...args) => touchUserState(...args),
      userSessionsDir: (...args) => userSessionsDir(...args),
    },
    conversationStateStore: createConversationStateStore(getDataDir()),
    workspaceService: {
      ensureUserWorkspace: (...args) => ensureUserWorkspace(...args),
      ensureConversationWorkspace: (...args) => ensureConversationWorkspace(...args),
    },
  });
}

let defaultSessionService: SessionService | null = null;

function ensureDefaultSessionService(): SessionService {
  if (!defaultSessionService) {
    defaultSessionService = getDefaultSessionService();
  }
  return defaultSessionService;
}

export async function getOrCreateActiveSession(identity: UserIdentity): Promise<SessionResult> {
  return ensureDefaultSessionService().getOrCreateActiveSession(identity);
}

export async function getOrCreateActiveSessionForTarget(
  identity: UserIdentity,
  target: ConversationTarget,
): Promise<SessionResult> {
  return ensureDefaultSessionService().getOrCreateActiveSessionForTarget(identity, target);
}

export async function createNewSession(identity: UserIdentity): Promise<SessionResult> {
  return ensureDefaultSessionService().createNewSession(identity);
}

export async function createNewSessionForTarget(
  identity: UserIdentity,
  target: ConversationTarget,
): Promise<SessionResult> {
  return ensureDefaultSessionService().createNewSessionForTarget(identity, target);
}

export async function listSessions(identity: UserIdentity): Promise<ListedSession[]> {
  return ensureDefaultSessionService().listSessions(identity);
}

export async function listSessionsForTarget(
  identity: UserIdentity,
  target: ConversationTarget,
): Promise<ListedSession[]> {
  return ensureDefaultSessionService().listSessionsForTarget(identity, target);
}

export async function resumeSession(identity: UserIdentity, ref: string): Promise<SessionResult> {
  return ensureDefaultSessionService().resumeSession(identity, ref);
}

export async function resumeSessionForTarget(
  identity: UserIdentity,
  target: ConversationTarget,
  ref: string,
): Promise<SessionResult> {
  return ensureDefaultSessionService().resumeSessionForTarget(identity, target, ref);
}

export async function readSessionState(
  identity: UserIdentity,
  target?: ConversationTarget,
): Promise<UserState | null> {
  return ensureDefaultSessionService().readSessionState(identity, target);
}

export async function writeSessionState(
  identity: UserIdentity,
  target: ConversationTarget | undefined,
  state: UserState,
): Promise<void> {
  return ensureDefaultSessionService().writeSessionState(identity, target, state);
}

export async function touchSession(openId: string, messageId: string): Promise<void> {
  return ensureDefaultSessionService().touchSession(openId, messageId);
}

export async function touchSessionForTarget(
  identity: UserIdentity,
  target: ConversationTarget,
  messageId: string,
): Promise<void> {
  return ensureDefaultSessionService().touchSessionForTarget(identity, target, messageId);
}

export function disposeAllSessions(): void {
  ensureDefaultSessionService().disposeAllSessions();
}

type ToolInspectionSession = {
  getActiveToolNames(): string[];
  getAllTools?(): Array<{ name: string }>;
};

export function getSessionDefaultToolNames(
  session: ToolInspectionSession,
  conversationTarget?: ConversationTarget,
): string[] {
  if (typeof session.getActiveToolNames !== "function") {
    return [];
  }

  const cached = defaultToolNamesBySession.get(session as object);
  if (cached) {
    const scopeKind = conversationTarget
      ? resolveDefaultToolScopeKind(conversationTarget)
      : cached.lastScopeKind;
    const cachedScopedTools = cached.byScope[scopeKind];
    if (cachedScopedTools) {
      return [...cachedScopedTools];
    }

    const allToolNames = typeof session.getAllTools === "function"
      ? new Set(session.getAllTools().map((tool) => tool.name))
      : undefined;
    const computed = applyScopeDefaultToolPolicy(cached.baseTools, allToolNames, scopeKind);
    cached.byScope[scopeKind] = computed;
    return [...computed];
  }

  if (typeof session.getAllTools === "function") {
    return getDefaultEnabledToolNames(
      session as Required<ToolInspectionSession>,
      conversationTarget,
    );
  }

  const fallbackScopeKind = resolveDefaultToolScopeKind(conversationTarget);
  return applyScopeDefaultToolPolicy(
    dedupeToolNames(session.getActiveToolNames()),
    undefined,
    fallbackScopeKind,
  );
}

function getSessionResourceOptions(
  state?: Pick<UserState, "globalAgentsSkillsEnabled"> | null,
): PiSessionResourceOptions | undefined {
  if (state?.globalAgentsSkillsEnabled === true) {
    return { loadGlobalAgentsSkills: true };
  }

  return undefined;
}

function applySavedToolSelection(
  session: Pick<AgentSession, "getActiveToolNames" | "getAllTools" | "setActiveToolsByName">,
  state?: Pick<UserState, "enabledTools"> | null,
  identity?: UserIdentity,
  conversationTarget?: ConversationTarget,
): void {
  if (
    typeof session.getActiveToolNames !== "function"
    || typeof session.getAllTools !== "function"
    || typeof session.setActiveToolsByName !== "function"
  ) {
    return;
  }

  const scopeKind = resolveDefaultToolScopeKind(conversationTarget);
  const allToolNames = new Set(session.getAllTools().map((tool) => tool.name));
  const defaultTools = ensureSessionDefaultToolNames(session, allToolNames, scopeKind);

  if (!Array.isArray(state?.enabledTools)) {
    const currentTools = session.getActiveToolNames();
    if (!haveSameToolNames(currentTools, defaultTools)) {
      session.setActiveToolsByName([...defaultTools]);
    }
  } else {
    const savedTools = state.enabledTools.filter((tool): tool is string => typeof tool === "string");
    session.setActiveToolsByName(savedTools.filter((tool) => allToolNames.has(tool)));
  }

  if (identity) {
    enforceHostMachineToolAccess(session, identity, conversationTarget);
  }
}

function resolveDefaultToolScopeKind(conversationTarget?: ConversationTarget): DefaultToolScopeKind {
  return !conversationTarget || conversationTarget.kind === "p2p" ? "p2p" : "group";
}

function ensureSessionDefaultToolNames(
  session: Required<ToolInspectionSession>,
  allToolNames: ReadonlySet<string>,
  scopeKind: DefaultToolScopeKind,
): string[] {
  let cached = defaultToolNamesBySession.get(session as object);
  if (!cached) {
    // 首次绑定时基于 session 原始激活工具捕获基线，避免后续修改污染默认配置。
    const baseTools = getBaseDefaultToolNames(session, allToolNames);
    const scopedTools = applyScopeDefaultToolPolicy(baseTools, allToolNames, scopeKind);
    cached = {
      baseTools,
      lastScopeKind: scopeKind,
      byScope: {
        [scopeKind]: scopedTools,
      },
    };
    defaultToolNamesBySession.set(session as object, cached);
    return scopedTools;
  }

  cached.lastScopeKind = scopeKind;
  let scopedTools = cached.byScope[scopeKind];
  if (!scopedTools) {
    scopedTools = applyScopeDefaultToolPolicy(cached.baseTools, allToolNames, scopeKind);
    cached.byScope[scopeKind] = scopedTools;
  }
  return scopedTools;
}

function getDefaultEnabledToolNames(
  session: Required<ToolInspectionSession>,
  conversationTarget?: ConversationTarget,
): string[] {
  const allToolNames = new Set(session.getAllTools().map((tool) => tool.name));
  const baseTools = getBaseDefaultToolNames(session, allToolNames);
  const scopeKind = resolveDefaultToolScopeKind(conversationTarget);
  return applyScopeDefaultToolPolicy(baseTools, allToolNames, scopeKind);
}

function getBaseDefaultToolNames(
  session: Required<ToolInspectionSession>,
  allToolNames: ReadonlySet<string>,
): string[] {
  const defaultTools = dedupeToolNames(session.getActiveToolNames());
  const defaultToolSet = new Set(defaultTools);

  for (const toolName of GATEWAY_DEFAULT_ENABLED_TOOL_NAMES) {
    if (allToolNames.has(toolName) && !defaultToolSet.has(toolName)) {
      defaultTools.push(toolName);
      defaultToolSet.add(toolName);
    }
  }

  return defaultTools;
}

function applyScopeDefaultToolPolicy(
  baseTools: string[],
  allToolNames: ReadonlySet<string> | undefined,
  scopeKind: DefaultToolScopeKind,
): string[] {
  if (scopeKind !== "p2p") {
    return baseTools.filter((toolName) => !P2P_DEFAULT_ENABLED_TOOL_NAME_SET.has(toolName));
  }

  const scopedTools = [...baseTools];
  const scopedToolSet = new Set(scopedTools);
  for (const toolName of P2P_DEFAULT_ENABLED_TOOL_NAMES) {
    if (allToolNames?.has(toolName) && !scopedToolSet.has(toolName)) {
      scopedTools.push(toolName);
      scopedToolSet.add(toolName);
    }
  }
  return scopedTools;
}

function dedupeToolNames(toolNames: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const toolName of toolNames) {
    if (seen.has(toolName)) {
      continue;
    }
    seen.add(toolName);
    result.push(toolName);
  }
  return result;
}

function haveSameToolNames(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((toolName, index) => toolName === right[index]);
}
