import type { Dirent } from "node:fs";
import { mkdir, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FeishuQuotedMessage } from "../feishu/inbound/types.js";
import { logger } from "../app/logger.js";

const DEFAULT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_MAX_FILES = 2000;
const DEFAULT_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const CLEANUP_BATCH_SIZE = 64;

export interface QuotedMessageCleanupOptions {
  /** 缓存过期时长（毫秒），默认 30 天 */
  maxAgeMs?: number;
  /** 最大缓存文件数，默认 2000 */
  maxFiles?: number;
  /** 自动清理节流间隔（毫秒），默认 1 小时 */
  cleanupIntervalMs?: number;
}

export interface QuotedMessageStore {
  getDataDir(): string;
  readQuotedMessage(messageId: string): Promise<FeishuQuotedMessage | null>;
  writeQuotedMessage(message: FeishuQuotedMessage): Promise<void>;
  cleanupQuotedMessages(): Promise<number>;
}

interface CachedFileMeta {
  name: string;
  filePath: string;
  mtimeMs: number;
}

function normalizeNonNegativeNumber(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, value);
}

async function runInBatches<T, R>(
  items: readonly T[],
  batchSize: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let index = 0; index < items.length; index += batchSize) {
    const batch = items.slice(index, index + batchSize);
    const batchResults = await Promise.all(batch.map(worker));
    results.push(...batchResults);
  }
  return results;
}

async function safeDeleteFile(filePath: string): Promise<boolean> {
  try {
    await unlink(filePath);
    return true;
  } catch {
    // 忽略单个文件删除失败（例如已被并发清理返回 ENOENT）
    return false;
  }
}

export function createQuotedMessageStore(
  dataDir = "./data",
  options?: QuotedMessageCleanupOptions,
): QuotedMessageStore {
  const maxAgeMs = normalizeNonNegativeNumber(options?.maxAgeMs, DEFAULT_MAX_AGE_MS);
  const maxFiles = Math.floor(normalizeNonNegativeNumber(options?.maxFiles, DEFAULT_MAX_FILES));
  const cleanupIntervalMs = normalizeNonNegativeNumber(
    options?.cleanupIntervalMs,
    DEFAULT_CLEANUP_INTERVAL_MS,
  );

  // 自动清理节流时间戳与并发防重入锁
  let lastCleanupTriggeredAt = 0;
  let activeCleanupPromise: Promise<number> | null = null;

  function quotedMessagesDir(): string {
    return join(dataDir, "quoted-messages");
  }

  function quotedMessagePath(messageId: string): string {
    return join(quotedMessagesDir(), `${encodeURIComponent(messageId)}.json`);
  }

  async function ensureDir(): Promise<void> {
    await mkdir(quotedMessagesDir(), { recursive: true });
  }

  async function executeCleanup(): Promise<number> {
    const dir = quotedMessagesDir();
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return 0;
      }
      throw error;
    }

    const jsonFileNames = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => entry.name);

    if (jsonFileNames.length === 0) {
      return 0;
    }

    const statsList = await runInBatches(jsonFileNames, CLEANUP_BATCH_SIZE, async (name) => {
      const filePath = join(dir, name);
      try {
        const fileStat = await stat(filePath);
        if (!fileStat.isFile()) {
          return null;
        }
        return {
          name,
          filePath,
          mtimeMs: fileStat.mtimeMs,
        } satisfies CachedFileMeta;
      } catch {
        // 文件可能已被并发删除，静默跳过
        return null;
      }
    });

    const now = Date.now();
    const expiredFiles: CachedFileMeta[] = [];
    const activeFiles: CachedFileMeta[] = [];

    for (const item of statsList) {
      if (!item) {
        continue;
      }
      if (now - item.mtimeMs > maxAgeMs) {
        expiredFiles.push(item);
      } else {
        activeFiles.push(item);
      }
    }

    let deletedExpired = 0;
    if (expiredFiles.length > 0) {
      const results = await runInBatches(expiredFiles, CLEANUP_BATCH_SIZE, (file) =>
        safeDeleteFile(file.filePath),
      );
      deletedExpired = results.filter(Boolean).length;
    }

    let deletedOverflow = 0;
    if (activeFiles.length > maxFiles) {
      // 超出数量上限时按修改时间从旧到新清理多余文件
      activeFiles.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
      const overflowFiles = activeFiles.slice(0, activeFiles.length - maxFiles);
      const results = await runInBatches(overflowFiles, CLEANUP_BATCH_SIZE, (file) =>
        safeDeleteFile(file.filePath),
      );
      deletedOverflow = results.filter(Boolean).length;
    }

    const deletedTotal = deletedExpired + deletedOverflow;
    if (deletedTotal > 0) {
      logger.info("Quoted message cache cleaned up", {
        dataDir,
        deletedTotal,
        deletedExpired,
        deletedOverflow,
        remainingFiles: Math.max(0, activeFiles.length - deletedOverflow),
      });
    }

    return deletedTotal;
  }

  async function cleanupQuotedMessages(): Promise<number> {
    if (activeCleanupPromise) {
      return activeCleanupPromise;
    }
    const run = executeCleanup().finally(() => {
      if (activeCleanupPromise === run) {
        activeCleanupPromise = null;
      }
    });
    activeCleanupPromise = run;
    return run;
  }

  function triggerCleanupIfNeeded(): void {
    if (activeCleanupPromise) {
      return;
    }
    const now = Date.now();
    if (lastCleanupTriggeredAt > 0 && now - lastCleanupTriggeredAt < cleanupIntervalMs) {
      return;
    }
    lastCleanupTriggeredAt = now;

    // 异步非阻塞触发清理，清理异常仅打 warn 日志，不影响写入结果
    void cleanupQuotedMessages().catch((error) => {
      logger.warn("Failed to clean up quoted message cache", {
        dataDir,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  async function readQuotedMessage(messageId: string): Promise<FeishuQuotedMessage | null> {
    try {
      const raw = await readFile(quotedMessagePath(messageId), "utf-8");
      return JSON.parse(raw) as FeishuQuotedMessage;
    } catch {
      return null;
    }
  }

  async function writeQuotedMessage(message: FeishuQuotedMessage): Promise<void> {
    await ensureDir();
    await writeFile(
      quotedMessagePath(message.messageId),
      JSON.stringify(message, null, 2),
      "utf-8",
    );
    logger.debug("Quoted message cached", {
      messageId: message.messageId,
      messageType: message.messageType,
    });
    triggerCleanupIfNeeded();
  }

  return {
    getDataDir: () => dataDir,
    readQuotedMessage,
    writeQuotedMessage,
    cleanupQuotedMessages,
  };
}

let defaultQuotedMessageStore = createQuotedMessageStore("./data");

export function setQuotedMessageDataDir(
  dir: string,
  options?: QuotedMessageCleanupOptions,
): void {
  defaultQuotedMessageStore = createQuotedMessageStore(dir, options);
}

export function readQuotedMessage(messageId: string): Promise<FeishuQuotedMessage | null> {
  return defaultQuotedMessageStore.readQuotedMessage(messageId);
}

export function writeQuotedMessage(message: FeishuQuotedMessage): Promise<void> {
  return defaultQuotedMessageStore.writeQuotedMessage(message);
}

export function cleanupQuotedMessages(): Promise<number> {
  return defaultQuotedMessageStore.cleanupQuotedMessages();
}
