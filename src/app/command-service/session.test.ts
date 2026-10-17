import { describe, expect, it, vi } from "vitest";
import { MemoryExtractionError } from "../../pi/memory.js";
import { createSessionCommandHandlers } from "./session.js";

describe("new session memory reporting", () => {
  it.each(["changed", "unchanged", "invalid", "unavailable"])("reports %s and still creates a new session", async (scenario) => {
    const rawOutput = `model-payload-${scenario}`;
    const sendTextReply = vi.fn();
    const createSession = vi.fn(async () => ({ activeSessionId: "new-session", piSession: {} }));
    const extractAndPersist = vi.fn(async () => {
      if (scenario === "invalid") throw new MemoryExtractionError(rawOutput, new Error("invalid-result"));
      if (scenario === "unavailable") throw new Error("request-failed-test");
      return { status: scenario, changes: scenario === "changed" ? [{ kind: "added", section: "偏好", text: "sample-change" }] : [], rawOutput };
    });
    const handlers = createSessionCommandHandlers({
      isConversationLocked: () => false,
      getActiveSession: async () => ({ piSession: {} }),
      getWorkspaceDir: () => "/test",
      memorySettingsStore: { readMemorySettings: async () => ({ enabled: true, model: { provider: "test", id: "memory" } }) },
      memoryService: { countVisibleUserTextChars: () => 100, isRetryableError: () => false, extractAndPersist },
      createSession, sendTextReply, sendCommandReply: vi.fn(),
    } as unknown as Parameters<typeof createSessionCommandHandlers>[0]);
    await handlers.handleNewOrResetCommand({ openId: "ou_test" }, { name: "new", args: "" });
    expect(createSession).toHaveBeenCalledOnce();
    expect(sendTextReply).toHaveBeenCalledOnce();
    const payload = sendTextReply.mock.calls[0][2] as string;
    expect(payload).toContain(scenario === "unavailable" ? "request-failed-test" : rawOutput);
    expect(extractAndPersist).toHaveBeenCalledOnce();
  });
});
