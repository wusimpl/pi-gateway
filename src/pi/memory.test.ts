import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createMemoryService, EMPTY_MEMORY_MARKDOWN, MemoryExtractionError } from "./memory.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("memory model output propagation", () => {
  it.each(["changed", "unchanged", "invalid", "error", "write-error"])("retains actual output on %s", async (scenario) => {
    const workspaceDir = await mkdtemp(join(tmpdir(), "gateway-memory-"));
    dirs.push(workspaceDir);
    const memory = EMPTY_MEMORY_MARKDOWN.replace("## 偏好", "## 偏好\n- [2026-10-17] 喜欢简洁回复。");
    const rawOutput = scenario === "invalid" ? "not-json-output"
      : JSON.stringify({ changed: scenario !== "unchanged", reason: "test-reason", memory_markdown: scenario === "unchanged" ? null : memory });
    const service = createMemoryService({
      registry: {
        find: (() => ({ provider: "test", id: "memory" })) as never,
        getApiKeyAndHeaders: (async () => ({ ok: true, apiKey: "test" })) as never,
      },
      completeModel: (async () => ({ content: [{ type: "text", text: rawOutput }], stopReason: scenario === "error" ? "error" : "stop" })) as never,
    });
    const request = service.extractAndPersist({ session: {}, workspaceDir: scenario === "write-error" ? join(workspaceDir, "missing") : workspaceDir, modelPreference: { provider: "test", id: "memory" } });
    if (["invalid", "error", "write-error"].includes(scenario)) {
      const error = await request.catch((error: unknown) => error);
      expect(error).toBeInstanceOf(MemoryExtractionError);
      expect((error as MemoryExtractionError).rawOutput).toBe(rawOutput);
    } else {
      const result = await request;
      expect(result.status).toBe(scenario);
      expect(result.rawOutput).toBe(rawOutput);
      if (scenario === "changed") {
        expect(await readFile(join(workspaceDir, "MEMORY.md"), "utf8")).toContain("喜欢简洁回复");
      }
    }
  });
});
