import { Type } from "@mariozechner/pi-ai";
import {
  defineTool,
  type ExtensionAPI,
  type ExtensionFactory,
} from "@mariozechner/pi-coding-agent";
import {
  getConversationTargetKey,
  type ConversationTarget,
} from "../../conversation.js";
import type { UserIdentity } from "../../types.js";
import {
  getWorkspaceContext,
  type WorkspaceContext,
} from "../workspace-identity.js";

/** 历史会话检索支持的消息角色 */
export type SessionSearchRole = "user" | "assistant" | "compaction";

/** 历史会话检索作用域，由网关根据当前聊天身份严格计算 */
export interface SessionSearchScope {
  scopeKey: string;
  sessionsDir: string;
  currentSessionId?: string;
}

/** session_search 检索入参 */
export interface SessionSearchQuery {
  query: string;
  after?: string;
  before?: string;
  includeCurrent?: boolean;
  limit?: number;
}

/** 单条历史会话命中结果 */
export interface SessionSearchMatch {
  sessionId: string;
  title: string;
  updatedAt: string;
  matchedTurnIndex: number;
  matchedAt: string;
  role: SessionSearchRole;
  sender?: string;
  snippet: string;
  score: number;
}

/** session_search 检索汇总结果 */
export interface SessionSearchResult {
  query: string;
  totalMatches: number;
  matches: SessionSearchMatch[];
  scannedSessions: number;
}

/** session_read 精读入参 */
export interface SessionReadQuery {
  sessionId: string;
  aroundTurn?: number;
  startTurn?: number;
  limit?: number;
}

/** 单轮历史会话内容 */
export interface SessionReadTurn {
  turnIndex: number;
  role: SessionSearchRole;
  sender?: string;
  timestamp: string;
  content: string;
}

/** session_read 精读结果 */
export interface SessionReadResult {
  sessionId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  totalTurns: number;
  startTurn: number;
  endTurn: number;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  turns: SessionReadTurn[];
}

/** 历史会话检索后端接口 */
export interface SessionSearchBackend {
  search(scope: SessionSearchScope, query: SessionSearchQuery): Promise<SessionSearchResult>;
  read(scope: SessionSearchScope, query: SessionReadQuery): Promise<SessionReadResult | null>;
}

/** 创建历史会话检索扩展的配置项 */
export interface CreateSessionSearchExtensionOptions {
  searchService: SessionSearchBackend;
  resolveSessionsDir: (identity: UserIdentity, conversationTarget?: ConversationTarget) => string;
  resolveWorkspaceContext?: (cwd: string, sessionManager?: object) => WorkspaceContext | null;
}

const DEFAULT_SEARCH_LIMIT = 6;
const MIN_SEARCH_LIMIT = 1;
const MAX_SEARCH_LIMIT = 10;

const DEFAULT_READ_LIMIT = 10;
const MIN_READ_LIMIT = 1;
const MAX_READ_LIMIT = 20;

function toToolResult(details: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(details, null, 2),
      },
    ],
    details,
  };
}

/** 解析可选布尔值，兼容字符串形式的 true/false */
function parseOptionalBoolean(value: unknown): unknown {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  return value;
}

/** 解析可选数值，兼容纯数字字符串 */
function parseOptionalNumber(value: unknown): unknown {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed !== "") {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return value;
}

/** 规范化 session_search 参数，兼容驼峰与下划线命名 */
function normalizeSearchArgs(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return {};
  }

  const raw = args as Record<string, unknown>;
  const normalized: Record<string, unknown> = { ...raw };

  const includeCurrent = parseOptionalBoolean(raw.include_current ?? raw.includeCurrent);
  if (includeCurrent !== undefined) {
    normalized.include_current = includeCurrent;
  }

  const limit = parseOptionalNumber(raw.limit);
  if (limit !== undefined) {
    normalized.limit = limit;
  }

  return normalized;
}

/** 规范化 session_read 参数，兼容驼峰与下划线命名 */
function normalizeReadArgs(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return {};
  }

  const raw = args as Record<string, unknown>;
  const normalized: Record<string, unknown> = { ...raw };

  const sessionId = raw.session_id ?? raw.sessionId;
  if (sessionId !== undefined) {
    normalized.session_id = sessionId;
  }

  const aroundTurn = parseOptionalNumber(raw.around_turn ?? raw.aroundTurn);
  if (aroundTurn !== undefined) {
    normalized.around_turn = aroundTurn;
  }

  const startTurn = parseOptionalNumber(raw.start_turn ?? raw.startTurn);
  if (startTurn !== undefined) {
    normalized.start_turn = startTurn;
  }

  const limit = parseOptionalNumber(raw.limit);
  if (limit !== undefined) {
    normalized.limit = limit;
  }

  return normalized;
}

/** 夹紧整数范围，非法或未传入时返回默认值 */
function clampInteger(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** 解析非负整数轮次下标 */
function parseNonNegativeTurnIndex(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return undefined;
  }
  return Math.max(0, Math.trunc(value));
}

/** 校验并清理时间过滤参数（YYYY-MM-DD 或 ISO 8601） */
function parseOptionalDateFilter(value: unknown, fieldName: "after" | "before"): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (Number.isNaN(Date.parse(trimmed))) {
    throw new Error(`${fieldName} 时间格式无效，请使用 YYYY-MM-DD 或 ISO 8601 时间字符串`);
  }
  return trimmed;
}

/** 基于当前执行上下文构造严格隔离的历史会话作用域 */
function resolveExecutionScope(
  ctx: {
    cwd: string;
    sessionManager?: object & {
      getSessionId?: () => string | undefined;
    };
  },
  options: CreateSessionSearchExtensionOptions,
): SessionSearchScope {
  const resolveContext = options.resolveWorkspaceContext ?? getWorkspaceContext;
  const workspaceContext = resolveContext(ctx.cwd, ctx.sessionManager);
  const openId = workspaceContext?.identity?.openId?.trim();
  if (!workspaceContext || !openId) {
    throw new Error("当前 workspace 没有关联到飞书会话上下文，无法检索历史会话");
  }

  const identity = workspaceContext.identity;
  const conversationTarget = workspaceContext.conversationTarget;
  const scopeKey = getConversationTargetKey(conversationTarget, openId);
  const sessionsDir = options.resolveSessionsDir(identity, conversationTarget)?.trim();
  if (!sessionsDir) {
    throw new Error("当前聊天作用域没有可用的历史会话目录");
  }

  const rawSessionId =
    typeof ctx.sessionManager?.getSessionId === "function"
      ? ctx.sessionManager.getSessionId()
      : undefined;
  const currentSessionId =
    typeof rawSessionId === "string" && rawSessionId.trim()
      ? rawSessionId.trim()
      : undefined;

  return {
    scopeKey,
    sessionsDir,
    ...(currentSessionId ? { currentSessionId } : {}),
  };
}

export function createSessionSearchExtension(
  options: CreateSessionSearchExtensionOptions,
): ExtensionFactory {
  const sessionSearchTool = defineTool({
    name: "session_search",
    label: "Session Search",
    description:
      "在当前聊天作用域的历史会话中检索过往讨论过的方案、结论、链接或细节，返回命中的会话标题、日期、摘要片段与轮次下标。不会读取整段历史，定位线索后可再调用 session_read 精读。",
    promptSnippet:
      "session_search: 检索当前聊天的历史会话记录，返回命中摘要与 matchedTurnIndex；定位线索后再用 session_read 精读。",
    promptGuidelines: [
      "当用户提到“之前”“上次”“上周”“之前聊过”“找一下之前的方案或链接”且当前上下文没有时，主动先调用 session_search，不要直接回复不知道或凭空猜测。",
      "提取 1-4 个核心关键词作为 query；如果第一组关键词没有命中，用 1-2 组同义词或更短的核心词再检索一次。",
      "若需要查找当前超长会话中被压缩掉的早期细节，传 include_current=true。",
      "先通过 session_search 定位线索，再决定是否调用 session_read 精读，不要盲目读取无关会话。",
      "向用户引用历史记录时注明对应日期；如果同一主题在不同时间有更新结论，以较新时间为准并明确说明变化。",
    ],
    parameters: Type.Object({
      query: Type.String({
        description: "检索关键词或短语，建议使用 1-4 个核心词。",
      }),
      after: Type.Optional(
        Type.String({
          description: "起始时间过滤（YYYY-MM-DD 或 ISO 时间字符串），可不传。",
        }),
      ),
      before: Type.Optional(
        Type.String({
          description: "结束时间过滤（YYYY-MM-DD 或 ISO 时间字符串），可不传。",
        }),
      ),
      include_current: Type.Optional(
        Type.Boolean({
          description: "是否包含当前正在进行的会话。默认 false；查找当前会话被压缩掉的早期内容时可传 true。",
          default: false,
        }),
      ),
      limit: Type.Optional(
        Type.Number({
          description: "返回结果条数上限，范围 1-10，默认 6。",
        }),
      ),
    }),
    prepareArguments: normalizeSearchArgs as any,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const normalized = normalizeSearchArgs(params);
      const scope = resolveExecutionScope(ctx, options);

      const query = typeof normalized.query === "string" ? normalized.query.trim() : "";
      if (!query) {
        throw new Error("query 不能为空");
      }

      const after = parseOptionalDateFilter(normalized.after, "after");
      const before = parseOptionalDateFilter(normalized.before, "before");
      const includeCurrent = normalized.include_current === true;
      const limit = clampInteger(
        normalized.limit,
        MIN_SEARCH_LIMIT,
        MAX_SEARCH_LIMIT,
        DEFAULT_SEARCH_LIMIT,
      );

      const searchQuery: SessionSearchQuery = {
        query,
        ...(after ? { after } : {}),
        ...(before ? { before } : {}),
        includeCurrent,
        limit,
      };

      const result = await options.searchService.search(scope, searchQuery);
      return toToolResult({
        query: result.query,
        totalMatches: result.totalMatches,
        scannedSessions: result.scannedSessions,
        matches: result.matches,
      });
    },
  });

  const sessionReadTool = defineTool({
    name: "session_read",
    label: "Session Read",
    description:
      "按轮次窗口精读当前聊天作用域内指定历史会话的完整对话内容，用于在 session_search 找到线索后查看命中处前后上下文。",
    promptSnippet:
      "session_read: 按轮次窗口精读指定历史会话的完整对话，配合 session_search 返回的 sessionId 和 matchedTurnIndex 使用。",
    promptGuidelines: [
      "用于在 session_search 找到线索后，按轮次窗口精读指定历史会话的完整对话。",
      "优先传 around_turn（使用 session_search 返回的 matchedTurnIndex）查看命中处前后上下文；需要继续往前或往后翻页时，再使用 start_turn 与 limit。",
      "根据返回的 hasMoreBefore、hasMoreAfter、startTurn、endTurn 判断是否需要继续翻页，不要一次性盲目拉取过多无关内容。",
      "如果返回 found: false，说明该会话不存在或不属于当前聊天作用域，不要编造内容。",
    ],
    parameters: Type.Object({
      session_id: Type.String({
        description: "要精读的历史会话 ID，通常来自 session_search 返回的 sessionId。",
      }),
      around_turn: Type.Optional(
        Type.Number({
          description: "围绕指定轮次下标（如 session_search 返回的 matchedTurnIndex）读取前后上下文，可不传。",
        }),
      ),
      start_turn: Type.Optional(
        Type.Number({
          description: "从指定轮次下标开始向后翻页读取，可不传。",
        }),
      ),
      limit: Type.Optional(
        Type.Number({
          description: "本次最多返回的轮次数，范围 1-20，默认 10。",
        }),
      ),
    }),
    prepareArguments: normalizeReadArgs as any,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const normalized = normalizeReadArgs(params);
      const scope = resolveExecutionScope(ctx, options);

      const sessionId =
        typeof normalized.session_id === "string" ? normalized.session_id.trim() : "";
      if (!sessionId) {
        throw new Error("session_id 不能为空");
      }

      const aroundTurn = parseNonNegativeTurnIndex(normalized.around_turn);
      const startTurn = parseNonNegativeTurnIndex(normalized.start_turn);
      const limit = clampInteger(
        normalized.limit,
        MIN_READ_LIMIT,
        MAX_READ_LIMIT,
        DEFAULT_READ_LIMIT,
      );

      const readQuery: SessionReadQuery = {
        sessionId,
        ...(aroundTurn !== undefined ? { aroundTurn } : {}),
        ...(startTurn !== undefined ? { startTurn } : {}),
        limit,
      };

      const result = await options.searchService.read(scope, readQuery);
      if (!result) {
        return toToolResult({
          found: false,
          sessionId,
          message: "未找到该历史会话，或该会话不属于当前聊天作用域。",
        });
      }

      return toToolResult({
        found: true,
        sessionId: result.sessionId,
        title: result.title,
        createdAt: result.createdAt,
        updatedAt: result.updatedAt,
        totalTurns: result.totalTurns,
        startTurn: result.startTurn,
        endTurn: result.endTurn,
        hasMoreBefore: result.hasMoreBefore,
        hasMoreAfter: result.hasMoreAfter,
        turns: result.turns,
      });
    },
  });

  return (pi: ExtensionAPI) => {
    pi.registerTool(sessionSearchTool);
    pi.registerTool(sessionReadTool);
  };
}
