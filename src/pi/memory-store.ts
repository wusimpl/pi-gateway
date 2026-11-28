import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

export const MEMORY_JSON_FILE_NAME = "MEMORY.json";
export const MEMORY_FILE_NAME = "MEMORY.md";
export const MEMORY_SECTIONS = ["人物信息", "长期目标", "偏好", "持续项目", "长期约束", "群聊共识"] as const;
const singleLine = z.string().trim().min(1).refine((value) => !/[\r\n]/.test(value));
export const memoryEntrySchema = z.object({
  id: z.string().uuid(),
  createdAt: z.string().min(1),
  createdSessionId: z.string().min(1).nullable(),
  updatedAt: z.string().min(1),
  updatedSessionId: z.string().min(1).nullable(),
  category: singleLine,
  content: singleLine,
}).strict();
const memoryDocumentSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  entries: z.array(memoryEntrySchema),
}).strict();
export type MemoryEntry = z.infer<typeof memoryEntrySchema>;
export type MemoryDocument = z.infer<typeof memoryDocumentSchema>;
export const memoryOperationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("added"), category: singleLine, content: singleLine }).strict(),
  z.object({ kind: z.literal("updated"), id: z.string().uuid(), category: singleLine, content: singleLine }).strict(),
  z.object({ kind: z.literal("removed"), id: z.string().uuid() }).strict(),
]);
export type MemoryOperation = z.infer<typeof memoryOperationSchema>;
export interface MemoryChange {
  kind: MemoryOperation["kind"];
  section: string;
  text: string;
  previousText?: string;
  previousSection?: string;
}

export async function atomicWriteFile(path: string, content: string): Promise<void> {
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, content, "utf-8");
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

export function renderMemoryMarkdown(document: MemoryDocument): string {
  const sections = [...new Set([...MEMORY_SECTIONS, ...document.entries.map((entry) => entry.category)])];
  return [
    "# 持久化记忆",
    "",
    "<!-- 由 MEMORY.json 自动生成，仅供读取；请勿直接编辑。 -->",
    ...sections.flatMap((category) => [
      "", `## ${category}`, "",
      ...document.entries.filter((entry) => entry.category === category)
        .map((entry) => `- [${entry.updatedAt.slice(0, 10)}] ${entry.content}`),
    ]),
    "",
  ].join("\n");
}

export async function readMemoryDocument(workspaceDir: string): Promise<MemoryDocument> {
  const raw = await readOptional(join(workspaceDir, MEMORY_JSON_FILE_NAME));
  if (raw !== null) {
    const document = memoryDocumentSchema.parse(JSON.parse(raw));
    if (new Set(document.entries.map((entry) => entry.id)).size !== document.entries.length) {
      throw new Error("INVALID_MEMORY_DUPLICATE_ID");
    }
    return document;
  }
  const markdown = await readOptional(join(workspaceDir, MEMORY_FILE_NAME));
  const document = migrateMemoryMarkdown(markdown ?? "");
  // JSON 提交前不改动旧 Markdown；迁移保留原日期，无法追溯的会话 ID 为 null。
  await atomicWriteFile(join(workspaceDir, MEMORY_JSON_FILE_NAME), `${JSON.stringify(document, null, 2)}\n`);
  return document;
}

export async function syncMemoryView(workspaceDir: string): Promise<MemoryDocument> {
  const document = await readMemoryDocument(workspaceDir);
  const path = join(workspaceDir, MEMORY_FILE_NAME);
  const markdown = renderMemoryMarkdown(document);
  if (await readOptional(path) !== markdown) await atomicWriteFile(path, markdown);
  return document;
}

export function migrateMemoryMarkdown(markdown: string): MemoryDocument {
  const entries: MemoryEntry[] = [];
  let category: string | undefined;
  for (const line of markdown.replace(/\r\n/g, "\n").split("\n")) {
    const text = line.trim();
    if (!text || text === "# 持久化记忆" || /^<!--.*-->$/.test(text)) continue;
    if (text.startsWith("## ") && text.slice(3).trim()) {
      category = text.slice(3).trim();
      continue;
    }
    const match = text.match(/^- \[(\d{4}-\d{2}-\d{2})\] (\S.*)$/);
    if (!category || !match) throw new Error("INVALID_MEMORY_MIGRATION_ENTRY");
    entries.push({
      id: randomUUID(), createdAt: match[1], updatedAt: match[1],
      createdSessionId: null, updatedSessionId: null, category, content: match[2],
    });
  }
  return { version: 1, revision: 0, entries };
}

export function describeMemoryOperations(document: MemoryDocument, operations: MemoryOperation[]): MemoryChange[] {
  const touched = new Set<string>();
  const contents = new Set(document.entries.map((entry) => entry.content));
  return operations.map((operation) => {
    if (operation.kind === "added") {
      if (contents.has(operation.content)) throw new Error("INVALID_MEMORY_DUPLICATE_CONTENT");
      contents.add(operation.content);
      return { kind: operation.kind, section: operation.category, text: operation.content };
    }
    if (touched.has(operation.id)) throw new Error("INVALID_MEMORY_DUPLICATE_OPERATION");
    touched.add(operation.id);
    const entry = document.entries.find((item) => item.id === operation.id);
    if (!entry) throw new Error("INVALID_MEMORY_UNKNOWN_ID");
    if (operation.kind === "removed") return { kind: operation.kind, section: entry.category, text: entry.content };
    if (entry.content === operation.content && entry.category === operation.category) {
      throw new Error("INVALID_MEMORY_NOOP_UPDATE");
    }
    return {
      kind: operation.kind, section: operation.category, text: operation.content,
      previousText: entry.content, previousSection: entry.category,
    };
  });
}

export async function commitMemoryOperations(input: {
  workspaceDir: string;
  baseline: MemoryDocument;
  operations: MemoryOperation[];
  sessionId: string;
  now: Date;
}): Promise<MemoryChange[]> {
  const current = await readMemoryDocument(input.workspaceDir);
  if (!isDeepStrictEqual(current, input.baseline)) throw new Error("MEMORY_BASELINE_CHANGED");
  const changes = describeMemoryOperations(current, input.operations);
  if (changes.length === 0) return [];
  const entries = current.entries.map((entry) => ({ ...entry }));
  const timestamp = input.now.toISOString();
  for (const operation of input.operations) {
    if (operation.kind === "added") {
      entries.push({
        id: randomUUID(), createdAt: timestamp, createdSessionId: input.sessionId,
        updatedAt: timestamp, updatedSessionId: input.sessionId,
        category: operation.category, content: operation.content,
      });
    } else {
      const index = entries.findIndex((entry) => entry.id === operation.id);
      if (operation.kind === "removed") entries.splice(index, 1);
      else entries[index] = {
        ...entries[index], category: operation.category, content: operation.content,
        updatedAt: timestamp, updatedSessionId: input.sessionId,
      };
    }
  }
  if (new Set(entries.map((entry) => entry.content)).size !== entries.length) {
    throw new Error("INVALID_MEMORY_DUPLICATE_CONTENT");
  }
  const document: MemoryDocument = { version: 1, revision: current.revision + 1, entries };
  await atomicWriteFile(join(input.workspaceDir, MEMORY_JSON_FILE_NAME), `${JSON.stringify(document, null, 2)}\n`);
  try {
    await atomicWriteFile(join(input.workspaceDir, MEMORY_FILE_NAME), renderMemoryMarkdown(document));
  } catch (cause) {
    // 权威数据已经提交，不能误报为未保存；创建会话前会再次同步读取视图。
    throw new Error("MEMORY_VIEW_SYNC_FAILED", { cause });
  }
  return changes;
}

async function readOptional(path: string): Promise<string | null> {
  try { return await readFile(path, "utf8"); }
  catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}
