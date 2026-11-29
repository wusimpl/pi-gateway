import { readdir, readFile, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type SessionSearchRole = "user" | "assistant" | "compaction";

export interface SessionSearchScope {
  /** 会话作用域唯一标识（如 openId 或 conversationKey） */
  scopeKey: string;
  /** 该作用域的 session JSONL 目录（不包含定时任务目录） */
  sessionsDir: string;
  /** 当前活跃会话 ID（可选） */
  currentSessionId?: string;
}

export interface SessionSearchQuery {
  /** 搜索关键词，支持空格分隔多个词 */
  query: string;
  /** 可选起始时间，支持 YYYY-MM-DD 或 ISO 时间 */
  after?: string;
  /** 可选结束时间，支持 YYYY-MM-DD 或 ISO 时间 */
  before?: string;
  /** 是否包含当前活跃会话自身，默认 false */
  includeCurrent?: boolean;
  /** 返回结果条数，默认 6，上限 10 */
  limit?: number;
}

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

export interface SessionSearchResult {
  query: string;
  totalMatches: number;
  matches: SessionSearchMatch[];
  scannedSessions: number;
}

export interface SessionReadQuery {
  sessionId: string;
  /** 以该轮次为中心读取前后上下文（与 startTurn 二选一） */
  aroundTurn?: number;
  /** 从该轮次开始顺序读取（0-based） */
  startTurn?: number;
  /** 读取轮次数量，默认 10，上限 20 */
  limit?: number;
}

export interface SessionReadTurn {
  turnIndex: number;
  role: SessionSearchRole;
  sender?: string;
  timestamp: string;
  content: string;
}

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

export interface SessionSearchService {
  search(scope: SessionSearchScope, query: SessionSearchQuery): Promise<SessionSearchResult>;
  read(scope: SessionSearchScope, query: SessionReadQuery): Promise<SessionReadResult | null>;
}

interface IndexedFileRow {
  file_path: string;
  session_id: string;
  mtime_ms: number;
  size_bytes: number;
  title: string;
  created_at: string;
  updated_at: string;
  turn_count: number;
}

interface TurnRow {
  session_id: string;
  turn_index: number;
  role: SessionSearchRole;
  sender: string | null;
  timestamp: string;
  content: string;
}

interface ParsedTurn {
  turnIndex: number;
  role: SessionSearchRole;
  sender?: string;
  timestamp: string;
  content: string;
}

interface ParsedSession {
  filePath: string;
  sessionId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  mtimeMs: number;
  sizeBytes: number;
  turns: ParsedTurn[];
}

interface SessionFile {
  filePath: string;
  mtimeMs: number;
  sizeBytes: number;
}

interface SearchCandidateRow extends TurnRow {
  title: string;
  updated_at: string;
}

const INDEX_FILE_NAME = ".search-index.sqlite";
const SCHEMA_VERSION = "1";
const DEFAULT_SEARCH_LIMIT = 6;
const MAX_SEARCH_LIMIT = 10;
const DEFAULT_READ_LIMIT = 10;
const MAX_READ_LIMIT = 20;
const MAX_READ_TURN_CHARS = 3_000;
const MAX_READ_TOTAL_CHARS = 16_000;
const USER_TEXT_ENTRY_TYPE = "feishu-visible-user-text";
const TRUNCATED_CONTENT_SUFFIX = "\n（内容过长已截断）";

const SENSITIVE_PATTERNS = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
  /\b(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|password|passwd|cookie|private[_ -]?key|client[_ -]?secret|secret)\b\s*[:=：]\s*\S+/i,
  /(?:密码|口令|验证码|访问令牌|刷新令牌|密钥|私钥|客户端密钥|Cookie)\s*[:：=]\s*\S+/i,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/i,
  /\b(?:sk|rk|pk|sess|ghp|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{16,}\b/i,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/,
  /\b(?!(?:ou|oc|om|ob|oi|od|op|ow)_)(?=[A-Za-z0-9_+/=-]{32,}\b)(?=[A-Za-z0-9_+/=-]*[A-Za-z])(?=[A-Za-z0-9_+/=-]*\d)[A-Za-z0-9_+/=-]+\b/,
  /\b(?:\d[ -]?){16,19}\b/,
  /\b\d{17}[\dXx]\b/,
  /(?:诊断为|确诊|病历|病史|检查结果|检验结果|影像结果|处方|用药方案|治疗方案|手术记录|住院记录|出院记录|基因检测|精神病|传染病|肿瘤|癌症|艾滋|HIV|怀孕|流产|不孕|性病)\s*[:：]?\s*[^\r\n]+/i,
];

class SchemaVersionMismatchError extends Error {
  constructor() {
    super("SESSION_SEARCH_SCHEMA_VERSION_MISMATCH");
    this.name = "SchemaVersionMismatchError";
  }
}

export function createSessionSearchService(): SessionSearchService {
  return {
    async search(scope, query) {
      const normalizedQuery = query.query.trim();
      if (!normalizedQuery) {
        return emptySearchResult(normalizedQuery);
      }

      const keywords = Array.from(new Set(normalizedQuery.split(/\s+/).map((word) => word.toLocaleLowerCase())))
        .filter(Boolean)
        .slice(0, 8);
      const afterTime = parseDateBoundary(query.after, "after", false);
      const beforeTime = parseDateBoundary(query.before, "before", true);
      if (afterTime !== undefined && beforeTime !== undefined && afterTime > beforeTime) {
        throw new Error("搜索时间范围无效：after 不能晚于 before");
      }

      const database = await openSyncedDatabase(scope.sessionsDir);
      if (!database) {
        return emptySearchResult(normalizedQuery);
      }

      try {
        const scannedSessions = readCount(
          database,
          "SELECT COUNT(DISTINCT session_id) AS count FROM indexed_files",
        );
        const rows = database.prepare(`
          SELECT
            turns.session_id,
            turns.turn_index,
            turns.role,
            turns.sender,
            turns.timestamp,
            turns.content,
            indexed_files.title,
            indexed_files.updated_at
          FROM turns
          INNER JOIN indexed_files ON indexed_files.session_id = turns.session_id
        `).all() as unknown as SearchCandidateRow[];
        const bestBySession = new Map<string, SessionSearchMatch>();
        const now = Date.now();

        for (const row of rows) {
          if (query.includeCurrent !== true && scope.currentSessionId && row.session_id === scope.currentSessionId) {
            continue;
          }
          const matchedAt = Date.parse(row.timestamp);
          if (afterTime !== undefined && (!Number.isFinite(matchedAt) || matchedAt < afterTime)) {
            continue;
          }
          if (beforeTime !== undefined && (!Number.isFinite(matchedAt) || matchedAt > beforeTime)) {
            continue;
          }

          const lowerContent = row.content.toLocaleLowerCase();
          const matchedKeywords = keywords.filter((keyword) => lowerContent.includes(keyword));
          if (matchedKeywords.length === 0) {
            continue;
          }
          const score = calculateScore(
            matchedKeywords.length,
            keywords.length,
            matchedAt,
            Date.parse(row.updated_at),
            now,
          );
          const match: SessionSearchMatch = {
            sessionId: row.session_id,
            title: row.title,
            updatedAt: row.updated_at,
            matchedTurnIndex: row.turn_index,
            matchedAt: row.timestamp,
            role: row.role,
            ...(row.sender ? { sender: row.sender } : {}),
            snippet: createSnippet(row.content, keywords),
            score,
          };
          const previous = bestBySession.get(row.session_id);
          if (!previous || compareMatches(match, previous) < 0) {
            bestBySession.set(row.session_id, match);
          }
        }

        const rankedMatches = Array.from(bestBySession.values()).sort(compareMatches);
        const limit = normalizeLimit(query.limit, DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT);
        return {
          query: normalizedQuery,
          totalMatches: rankedMatches.length,
          matches: rankedMatches.slice(0, limit),
          scannedSessions,
        };
      } finally {
        database.close();
      }
    },

    async read(scope, query) {
      if (!query.sessionId.trim()) {
        return null;
      }
      const database = await openSyncedDatabase(scope.sessionsDir);
      if (!database) {
        return null;
      }

      try {
        const session = database.prepare(`
          SELECT session_id, title, created_at, updated_at, turn_count
          FROM indexed_files
          WHERE session_id = ?
          LIMIT 1
        `).get(query.sessionId) as unknown as Pick<IndexedFileRow, "session_id" | "title" | "created_at" | "updated_at" | "turn_count"> | undefined;
        if (!session) {
          return null;
        }

        const limit = normalizeLimit(query.limit, DEFAULT_READ_LIMIT, MAX_READ_LIMIT);
        const totalTurns = session.turn_count;
        const requestedStart = query.aroundTurn !== undefined
          ? Math.max(0, Math.floor(normalizeFiniteNumber(query.aroundTurn) - Math.floor(limit / 2)))
          : Math.max(0, Math.floor(normalizeFiniteNumber(query.startTurn ?? 0)));
        const startTurn = query.aroundTurn !== undefined
          ? Math.min(requestedStart, Math.max(0, totalTurns - limit))
          : Math.min(requestedStart, totalTurns);
        const rows = database.prepare(`
          SELECT session_id, turn_index, role, sender, timestamp, content
          FROM turns
          WHERE session_id = ? AND turn_index >= ?
          ORDER BY turn_index ASC
          LIMIT ?
        `).all(query.sessionId, startTurn, limit) as unknown as TurnRow[];

        const turns: SessionReadTurn[] = [];
        let totalCharacters = 0;
        for (const row of rows) {
          const content = truncateTurnContent(row.content);
          if (totalCharacters + content.length > MAX_READ_TOTAL_CHARS) {
            break;
          }
          turns.push({
            turnIndex: row.turn_index,
            role: row.role,
            ...(row.sender ? { sender: row.sender } : {}),
            timestamp: row.timestamp,
            content,
          });
          totalCharacters += content.length;
        }

        const endTurn = turns.length > 0 ? turns[turns.length - 1].turnIndex : startTurn - 1;
        return {
          sessionId: session.session_id,
          title: session.title,
          createdAt: session.created_at,
          updatedAt: session.updated_at,
          totalTurns,
          startTurn,
          endTurn,
          hasMoreBefore: startTurn > 0,
          hasMoreAfter: endTurn < totalTurns - 1,
          turns,
        };
      } finally {
        database.close();
      }
    },
  };
}

function emptySearchResult(query: string): SessionSearchResult {
  return { query, totalMatches: 0, matches: [], scannedSessions: 0 };
}

function normalizeLimit(value: number | undefined, fallback: number, maximum: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(1, Math.min(maximum, Math.floor(value)));
}

function normalizeFiniteNumber(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function parseDateBoundary(value: string | undefined, field: "after" | "before", endOfDay: boolean): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const normalized = value.trim();
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalized);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (isValidCalendarDate(year, month, day)) {
      const parsed = new Date(0);
      parsed.setFullYear(year, month - 1, day);
      parsed.setHours(
        endOfDay ? 23 : 0,
        endOfDay ? 59 : 0,
        endOfDay ? 59 : 0,
        endOfDay ? 999 : 0,
      );
      return parsed.getTime();
    }
  } else {
    const isoDate = /^(\d{4})-(\d{2})-(\d{2})T/.exec(normalized);
    const parsed = Date.parse(normalized);
    if (
      isoDate
      && isValidCalendarDate(Number(isoDate[1]), Number(isoDate[2]), Number(isoDate[3]))
      && Number.isFinite(parsed)
    ) {
      return parsed;
    }
  }
  throw new Error(`${field} 日期格式无效，请使用 YYYY-MM-DD 或 ISO 时间`);
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  const parsed = new Date(0);
  parsed.setUTCFullYear(year, month - 1, day);
  parsed.setUTCHours(0, 0, 0, 0);
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

function calculateScore(
  matchedKeywordCount: number,
  keywordCount: number,
  matchedAt: number,
  updatedAt: number,
  now: number,
): number {
  const ratio = matchedKeywordCount / keywordCount;
  const allKeywordsBonus = matchedKeywordCount === keywordCount ? 1_000 : 0;
  const turnRecency = calculateRecency(matchedAt, now);
  const sessionRecency = calculateRecency(updatedAt, now);
  return Number((allKeywordsBonus + ratio * 100 + matchedKeywordCount * 10 + turnRecency * 1.2 + sessionRecency * 0.8).toFixed(6));
}

function calculateRecency(timestamp: number, now: number): number {
  if (!Number.isFinite(timestamp)) {
    return 0;
  }
  const ageDays = Math.max(0, now - timestamp) / 86_400_000;
  return 1 / (1 + ageDays / 365);
}

function compareMatches(left: SessionSearchMatch, right: SessionSearchMatch): number {
  return right.score - left.score
    || Date.parse(right.matchedAt) - Date.parse(left.matchedAt)
    || Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
    || left.sessionId.localeCompare(right.sessionId);
}

function createSnippet(content: string, keywords: string[]): string {
  const normalized = content.replace(/\s+/g, " ").trim();
  const lowerContent = normalized.toLocaleLowerCase();
  let firstMatchIndex = normalized.length;
  let firstMatchLength = 0;
  for (const keyword of keywords) {
    const index = lowerContent.indexOf(keyword);
    if (index >= 0 && index < firstMatchIndex) {
      firstMatchIndex = index;
      firstMatchLength = keyword.length;
    }
  }
  if (firstMatchIndex === normalized.length) {
    firstMatchIndex = 0;
  }
  const start = Math.max(0, firstMatchIndex - 80);
  const end = Math.min(normalized.length, firstMatchIndex + firstMatchLength + 80);
  return `${start > 0 ? "…" : ""}${normalized.slice(start, end)}${end < normalized.length ? "…" : ""}`;
}

function truncateTurnContent(content: string): string {
  if (content.length <= MAX_READ_TURN_CHARS) {
    return content;
  }
  return `${content.slice(0, MAX_READ_TURN_CHARS)}${TRUNCATED_CONTENT_SUFFIX}`;
}

async function openSyncedDatabase(sessionsDir: string): Promise<DatabaseSync | null> {
  try {
    const directoryStat = await stat(sessionsDir);
    if (!directoryStat.isDirectory()) {
      return null;
    }
  } catch (error) {
    if (isMissingPathError(error)) {
      return null;
    }
    throw error;
  }

  const databasePath = join(sessionsDir, INDEX_FILE_NAME);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let database: DatabaseSync | undefined;
    try {
      const existingSize = await readFileSize(databasePath);
      database = new DatabaseSync(databasePath);
      initializeDatabase(database, existingSize === undefined || existingSize === 0);
      await synchronizeIndex(database, sessionsDir);
      return database;
    } catch (error) {
      try {
        database?.close();
      } catch {
        // 数据库已损坏时，关闭也可能失败，后续会直接重建缓存文件。
      }
      if (attempt === 0 && isRecoverableDatabaseError(error)) {
        await removeDatabaseFiles(databasePath);
        continue;
      }
      throw error;
    }
  }
  throw new Error("会话搜索索引初始化失败");
}

function initializeDatabase(database: DatabaseSync, isNewDatabase: boolean): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS indexed_files (
      file_path TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      mtime_ms REAL NOT NULL,
      size_bytes INTEGER NOT NULL,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      turn_count INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS turns (
      session_id TEXT NOT NULL,
      turn_index INTEGER NOT NULL,
      role TEXT NOT NULL,
      sender TEXT,
      timestamp TEXT NOT NULL,
      content TEXT NOT NULL,
      PRIMARY KEY (session_id, turn_index)
    );
  `);
  const versionRow = database.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined;
  if (!versionRow) {
    if (!isNewDatabase) {
      throw new SchemaVersionMismatchError();
    }
    database.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(SCHEMA_VERSION);
    return;
  }
  if (versionRow.value !== SCHEMA_VERSION) {
    throw new SchemaVersionMismatchError();
  }
}

async function synchronizeIndex(database: DatabaseSync, sessionsDir: string): Promise<void> {
  const sessionFiles = await listSessionFiles(sessionsDir);
  const indexedRows = database.prepare(`
    SELECT file_path, session_id, mtime_ms, size_bytes, title, created_at, updated_at, turn_count
    FROM indexed_files
  `).all() as unknown as IndexedFileRow[];
  const indexedByPath = new Map(indexedRows.map((row) => [row.file_path, row]));
  const currentPaths = new Set(sessionFiles.map((file) => file.filePath));
  const removedRows = indexedRows.filter((row) => !currentPaths.has(row.file_path));
  const changedFiles = sessionFiles.filter((file) => {
    const indexed = indexedByPath.get(file.filePath);
    return !indexed || indexed.mtime_ms !== file.mtimeMs || indexed.size_bytes !== file.sizeBytes;
  });
  if (removedRows.length === 0 && changedFiles.length === 0) {
    return;
  }

  const parsedChanges = await Promise.all(changedFiles.map(async (file) => ({
    file,
    parsed: await parseSessionFile(file),
  })));

  database.exec("BEGIN IMMEDIATE");
  try {
    const deleteTurns = database.prepare("DELETE FROM turns WHERE session_id = ?");
    const deleteIndexedFile = database.prepare("DELETE FROM indexed_files WHERE file_path = ?");
    for (const row of removedRows) {
      deleteTurns.run(row.session_id);
      deleteIndexedFile.run(row.file_path);
    }

    const upsertIndexedFile = database.prepare(`
      INSERT INTO indexed_files (
        file_path, session_id, mtime_ms, size_bytes, title, created_at, updated_at, turn_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(file_path) DO UPDATE SET
        session_id = excluded.session_id,
        mtime_ms = excluded.mtime_ms,
        size_bytes = excluded.size_bytes,
        title = excluded.title,
        created_at = excluded.created_at,
        updated_at = excluded.updated_at,
        turn_count = excluded.turn_count
    `);
    const insertTurn = database.prepare(`
      INSERT INTO turns (session_id, turn_index, role, sender, timestamp, content)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    for (const change of parsedChanges) {
      const previous = indexedByPath.get(change.file.filePath);
      if (previous) {
        deleteTurns.run(previous.session_id);
      }
      deleteIndexedFile.run(change.file.filePath);
      if (!change.parsed) {
        continue;
      }
      deleteTurns.run(change.parsed.sessionId);
      upsertIndexedFile.run(
        change.parsed.filePath,
        change.parsed.sessionId,
        change.parsed.mtimeMs,
        change.parsed.sizeBytes,
        change.parsed.title,
        change.parsed.createdAt,
        change.parsed.updatedAt,
        change.parsed.turns.length,
      );
      for (const turn of change.parsed.turns) {
        insertTurn.run(
          change.parsed.sessionId,
          turn.turnIndex,
          turn.role,
          turn.sender ?? null,
          turn.timestamp,
          turn.content,
        );
      }
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

async function listSessionFiles(sessionsDir: string): Promise<SessionFile[]> {
  const entries = await readdir(sessionsDir, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"));
  const resolved = await Promise.all(files.map(async (entry): Promise<SessionFile | null> => {
    const filePath = join(sessionsDir, entry.name);
    try {
      const fileStat = await stat(filePath);
      return { filePath, mtimeMs: fileStat.mtimeMs, sizeBytes: fileStat.size };
    } catch (error) {
      if (isMissingPathError(error)) {
        return null;
      }
      throw error;
    }
  }));
  return resolved.filter((file): file is SessionFile => file !== null);
}

async function parseSessionFile(file: SessionFile): Promise<ParsedSession | null> {
  let raw: string;
  try {
    raw = await readFile(file.filePath, "utf8");
  } catch (error) {
    if (isMissingPathError(error)) {
      return null;
    }
    throw error;
  }

  const entries: Array<Record<string, unknown>> = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(line);
      if (isRecord(parsed)) {
        entries.push(parsed);
      }
    } catch {
      // 单行损坏不影响同一文件内其他有效记录。
    }
  }

  const header = entries.find((entry) => entry.type === "session");
  if (!header) {
    return null;
  }
  const sessionId = readNonEmptyString(header.id) ?? readNonEmptyString(header.sessionId);
  if (!sessionId) {
    return null;
  }
  const fallbackTimestamp = new Date(file.mtimeMs).toISOString();
  const createdAt = normalizeTimestamp(header.timestamp ?? header.createdAt, fallbackTimestamp);
  const hasVisibleUserText = entries.some((entry) => (
    entry.type === "custom"
    && entry.customType === USER_TEXT_ENTRY_TYPE
    && readVisibleUserText(entry.data) !== undefined
  ));
  const turns: ParsedTurn[] = [];
  let preferredTitle: string | undefined;
  let latestTimestamp = Date.parse(createdAt);

  for (const entry of entries) {
    const entryTimestamp = normalizeTimestamp(entry.timestamp, createdAt);
    latestTimestamp = Math.max(latestTimestamp, Date.parse(entryTimestamp));
    if (entry.type === "session_info") {
      const name = readNonEmptyString(entry.name);
      if (name) {
        preferredTitle = redactSensitiveText(name);
      }
      continue;
    }

    if (entry.type === "custom" && entry.customType === USER_TEXT_ENTRY_TYPE) {
      const visible = readVisibleUserText(entry.data);
      if (visible) {
        turns.push({
          turnIndex: turns.length,
          role: "user",
          ...(visible.sender ? { sender: redactSensitiveText(visible.sender) } : {}),
          timestamp: entryTimestamp,
          content: redactSensitiveText(visible.text),
        });
      }
      continue;
    }

    if (entry.type === "message" && isRecord(entry.message)) {
      const role = entry.message.role;
      if (role === "assistant" || (role === "user" && !hasVisibleUserText)) {
        const content = extractTextBlocks(entry.message.content);
        if (content) {
          const messageTimestamp = normalizeTimestamp(entry.message.timestamp, entryTimestamp);
          latestTimestamp = Math.max(latestTimestamp, Date.parse(messageTimestamp));
          turns.push({
            turnIndex: turns.length,
            role,
            timestamp: messageTimestamp,
            content: redactSensitiveText(content),
          });
        }
      }
      continue;
    }

    if (entry.type === "compaction") {
      const summary = readNonEmptyString(entry.summary);
      if (summary) {
        turns.push({
          turnIndex: turns.length,
          role: "compaction",
          timestamp: entryTimestamp,
          content: redactSensitiveText(summary),
        });
      }
    }
  }

  const firstUserText = turns.find((turn) => turn.role === "user")?.content;
  const title = preferredTitle
    ?? (firstUserText ? truncateTitle(firstUserText) : sessionId);
  return {
    filePath: file.filePath,
    sessionId,
    title,
    createdAt,
    updatedAt: new Date(latestTimestamp).toISOString(),
    mtimeMs: file.mtimeMs,
    sizeBytes: file.sizeBytes,
    turns,
  };
}

function readVisibleUserText(data: unknown): { text: string; sender?: string } | undefined {
  if (!isRecord(data)) {
    return undefined;
  }
  const text = readNonEmptyString(data.text);
  if (!text) {
    return undefined;
  }
  const openId = readNonEmptyString(data.openId);
  const name = readNonEmptyString(data.name);
  const sender = name && openId ? `${name} / ${openId}` : openId ?? name;
  return { text, ...(sender ? { sender } : {}) };
}

function extractTextBlocks(content: unknown): string {
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .filter((block): block is Record<string, unknown> => isRecord(block) && block.type === "text")
    .map((block) => readNonEmptyString(block.text))
    .filter((text): text is string => text !== undefined)
    .join("\n")
    .trim();
}

function truncateTitle(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  return Array.from(normalized).slice(0, 60).join("");
}

function normalizeTimestamp(value: unknown, fallback: string): string {
  let timestamp: number;
  if (typeof value === "number") {
    timestamp = value;
  } else if (typeof value === "string" && value.trim()) {
    timestamp = Date.parse(value);
  } else {
    return fallback;
  }
  if (!Number.isFinite(timestamp)) {
    return fallback;
  }
  return new Date(timestamp).toISOString();
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const normalized = value.trim();
  return normalized || undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function redactSensitiveText(text: string): string {
  let redacted = text;
  for (const pattern of SENSITIVE_PATTERNS) {
    const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
    redacted = redacted.replace(new RegExp(pattern.source, flags), "[已脱敏]");
  }
  return redacted;
}

function readCount(database: DatabaseSync, sql: string): number {
  const row = database.prepare(sql).get() as { count: number };
  return row.count;
}

async function readFileSize(filePath: string): Promise<number | undefined> {
  try {
    return (await stat(filePath)).size;
  } catch (error) {
    if (isMissingPathError(error)) {
      return undefined;
    }
    throw error;
  }
}

function isMissingPathError(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

function isRecoverableDatabaseError(error: unknown): boolean {
  if (error instanceof SchemaVersionMismatchError) {
    return true;
  }
  if (!isRecord(error)) {
    return false;
  }
  const code = typeof error.code === "string" ? error.code : "";
  const message = typeof error.message === "string" ? error.message.toLocaleLowerCase() : "";
  return code.startsWith("ERR_SQLITE")
    || message.includes("database disk image is malformed")
    || message.includes("file is not a database");
}

async function removeDatabaseFiles(databasePath: string): Promise<void> {
  await Promise.allSettled([
    unlink(databasePath),
    unlink(`${databasePath}-shm`),
    unlink(`${databasePath}-wal`),
    unlink(`${databasePath}-journal`),
  ]);
}
