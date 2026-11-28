import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryService, MemoryExtractionError, parseMemoryExtractionResult } from "./memory.js";
import { commitMemoryOperations, readMemoryDocument, renderMemoryMarkdown, syncMemoryView, type MemoryOperation } from "./memory-store.js";

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });
async function workspace() {
  const dir = await mkdtemp(join(tmpdir(), "gateway-memory-")); dirs.push(dir); return dir;
}
const legacy = "# 持久化记忆\n\n## 偏好\n- [2026-10-01] 喜欢简洁回复。\n\n## 地图方案\n- [2026-09-20] 使用高德地图。\n";
function serviceFor(operations: MemoryOperation[], stopReason = "stop") {
  const rawOutput = JSON.stringify({ reason: "test-reason", operations });
  const completeModel = vi.fn(async () => ({ content: [{ type: "text", text: rawOutput }], stopReason }));
  const service = createMemoryService({
    registry: { find: (() => ({ provider: "test", id: "memory" })) as never, getApiKeyAndHeaders: (async () => ({ ok: true, apiKey: "test" })) as never },
    completeModel: completeModel as never, now: () => new Date("2026-10-17T00:00:00Z"),
  });
  return { service, rawOutput, completeModel };
}
const preference = { provider: "test", id: "memory" };

describe("structured memory persistence", () => {
  it("awaits the start notification before requesting the model", async () => {
    const dir = await workspace();
    const { service, completeModel } = serviceFor([]);
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const onExtractionStart = vi.fn(() => pending);
    const running = service.extractAndPersist({ session: {}, workspaceDir: dir, modelPreference: preference, sessionId: "s", confirmChanges: vi.fn(), onExtractionStart });
    await vi.waitFor(() => expect(onExtractionStart).toHaveBeenCalledOnce());
    expect(completeModel).not.toHaveBeenCalled();
    finish();
    await running;
    expect(completeModel).toHaveBeenCalledOnce();
  });

  it("does not notify or request when no authenticated model is available", async () => {
    const completeModel = vi.fn();
    const onExtractionStart = vi.fn();
    const service = createMemoryService({
      registry: { find: (() => undefined) as never, getApiKeyAndHeaders: vi.fn() },
      completeModel,
    });
    await expect(service.extractAndPersist({ session: {}, workspaceDir: await workspace(), modelPreference: preference, sessionId: "s", confirmChanges: vi.fn(), onExtractionStart })).rejects.toThrow();
    expect(onExtractionStart).not.toHaveBeenCalled();
    expect(completeModel).not.toHaveBeenCalled();
  });

  it("migrates legacy entries without inventing source sessions and regenerates the view", async () => {
    const dir = await workspace();
    await writeFile(join(dir, "MEMORY.md"), legacy);
    const first = await syncMemoryView(dir);
    expect(first.entries).toHaveLength(2);
    expect(first.entries[0]).toMatchObject({ createdAt: "2026-10-01", createdSessionId: null, updatedSessionId: null, category: "偏好", content: "喜欢简洁回复。" });
    expect(await readMemoryDocument(dir)).toEqual(first);
    await writeFile(join(dir, "MEMORY.md"), "modified-view");
    await syncMemoryView(dir);
    expect(await readFile(join(dir, "MEMORY.md"), "utf8")).toBe(renderMemoryMarkdown(first));
  });

  it("rejects malformed migration without overwriting the old file", async () => {
    const dir = await workspace();
    await writeFile(join(dir, "MEMORY.md"), "unrecognized");
    await expect(readMemoryDocument(dir)).rejects.toThrow();
    expect(await readFile(join(dir, "MEMORY.md"), "utf8")).toBe("unrecognized");
    await expect(readFile(join(dir, "MEMORY.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("waits for confirmation and applies only selected changes, preserving metadata", async () => {
    const dir = await workspace();
    await writeFile(join(dir, "MEMORY.md"), legacy);
    const baseline = await syncMemoryView(dir);
    const operations: MemoryOperation[] = [
      { kind: "added", category: "偏好", content: "偏好意译。" },
      { kind: "updated", id: baseline.entries[0].id, category: "偏好", content: "喜欢详细回复。" },
      { kind: "removed", id: baseline.entries[1].id },
    ];
    const { service } = serviceFor(operations);
    const confirmChanges = vi.fn(async (changes) => {
      expect(changes).toHaveLength(3);
      expect(changes[1].previousText).toBe(baseline.entries[0].content);
      expect(await readMemoryDocument(dir)).toEqual(baseline);
      return { status: "answered" as const, selectedIndices: [0, 1] };
    });
    const result = await service.extractAndPersist({ session: {}, workspaceDir: dir, modelPreference: preference, sessionId: "source-session", confirmChanges });
    expect(result.status).toBe("changed");
    expect(result.changes).toHaveLength(2);
    expect(confirmChanges).toHaveBeenCalledOnce();
    const saved = await readMemoryDocument(dir);
    expect(saved.revision).toBe(1);
    expect(saved.entries).toHaveLength(3);
    expect(saved.entries[0]).toMatchObject({ id: baseline.entries[0].id, createdAt: baseline.entries[0].createdAt, createdSessionId: null, updatedSessionId: "source-session" });
    expect(saved.entries[1]).toEqual(baseline.entries[1]);
    expect(saved.entries[2]).toMatchObject({ createdSessionId: "source-session", createdAt: "2026-10-17T00:00:00.000Z" });
    expect(await readFile(join(dir, "MEMORY.md"), "utf8")).toBe(renderMemoryMarkdown(saved));
  });

  it.each(["cancelled", "timeout", "aborted", "empty"])("does not write when confirmation is %s", async (status) => {
    const dir = await workspace(); const baseline = await syncMemoryView(dir);
    const { service } = serviceFor([{ kind: "added", category: "偏好", content: "偏好骑行。" }]);
    const result = await service.extractAndPersist({ session: {}, workspaceDir: dir, modelPreference: preference, sessionId: "s", confirmChanges: async () => ({ status: status === "empty" ? "answered" : status as "cancelled" | "timeout" | "aborted", selectedIndices: [] }) });
    expect(result.status).toBe("skipped");
    expect(await readMemoryDocument(dir)).toEqual(baseline);
  });

  it("does not ask for confirmation without changes", async () => {
    const dir = await workspace(); const confirmChanges = vi.fn();
    const result = await serviceFor([]).service.extractAndPersist({ session: {}, workspaceDir: dir, modelPreference: preference, sessionId: "s", confirmChanges });
    expect(result.status).toBe("unchanged"); expect(result.reason).toBe("test-reason"); expect(confirmChanges).not.toHaveBeenCalled();
  });

  it("removes exact IDs, refuses stale baseline and cannot repeat a commit", async () => {
    const dir = await workspace(); await writeFile(join(dir, "MEMORY.md"), legacy);
    const baseline = await syncMemoryView(dir);
    const input = { workspaceDir: dir, baseline, operations: [{ kind: "removed" as const, id: baseline.entries[0].id }], sessionId: "s", now: new Date() };
    await commitMemoryOperations(input);
    expect((await readMemoryDocument(dir)).entries).toEqual([baseline.entries[1]]);
    await expect(commitMemoryOperations(input)).rejects.toThrow("MEMORY_BASELINE_CHANGED");
  });

  it("does not retry after confirmation or overwrite a changed baseline", async () => {
    const dir = await workspace();
    const { service } = serviceFor([{ kind: "added", category: "偏好", content: "candidate" }]);
    const error = await service.extractAndPersist({
      session: {}, workspaceDir: dir, modelPreference: preference, sessionId: "s",
      confirmChanges: async () => {
        const document = await readMemoryDocument(dir);
        await writeFile(join(dir, "MEMORY.json"), JSON.stringify({ ...document, revision: document.revision + 1 }));
        return { status: "answered", selectedIndices: [0] };
      },
    }).catch((error) => error);
    expect(error).toBeInstanceOf(MemoryExtractionError);
    expect(service.isRetryableError(error)).toBe(false);
    expect((await readMemoryDocument(dir)).entries).toEqual([]);
  });

  it("rejects invalid targets and sensitive candidates before confirmation", async () => {
    expect(() => parseMemoryExtractionResult(JSON.stringify({ reason: "x", operations: [{ kind: "added", category: "偏好", content: "密码：example-secret" }] }))).toThrow("SENSITIVE_MEMORY_CONTENT");
    const dir = await workspace(); const confirmChanges = vi.fn();
    const { service, rawOutput } = serviceFor([{ kind: "removed", id: "123e4567-e89b-42d3-a456-426614174000" }]);
    const error = await service.extractAndPersist({ session: {}, workspaceDir: dir, modelPreference: preference, sessionId: "s", confirmChanges }).catch((error) => error);
    expect(error).toBeInstanceOf(MemoryExtractionError); expect(error.rawOutput).toBe(rawOutput); expect(confirmChanges).not.toHaveBeenCalled();
  });
});
