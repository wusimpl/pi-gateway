import { describe, expect, it, vi } from "vitest";
import { MemoryExtractionError } from "../../pi/memory.js";
import { createSessionCommandHandlers } from "./session.js";

describe("new session memory reporting", () => {
  it.each(["request", "retry", "disabled", "short", "unconfigured", "reset", "unavailable"])("sends progress only before a model request: %s", async (scenario) => {
    const sendTextReply = vi.fn(async () => undefined);
    const events: string[] = [];
    sendTextReply.mockImplementation(async () => { events.push("reply"); });
    const extractAndPersist = vi.fn(async (input) => {
      if (scenario === "unavailable") throw new Error("model-unavailable");
      await input.onExtractionStart();
      events.push("request");
      if (scenario === "retry" && extractAndPersist.mock.calls.length === 1) throw new Error("transient");
      return { status: "unchanged", changes: [], reason: "r", rawOutput: "" };
    });
    const createSession = vi.fn(async () => ({ activeSessionId: "new", piSession: {} }));
    const handlers = createSessionCommandHandlers({
      isConversationLocked: () => false,
      getActiveSession: async () => ({ activeSessionId: "origin", piSession: {} }),
      getWorkspaceDir: () => "/test",
      memorySettingsStore: { readMemorySettings: async () => scenario === "unconfigured" ? undefined : ({ enabled: scenario !== "disabled", model: { provider: "test", id: "memory" } }) },
      memoryService: { countVisibleUserTextChars: () => scenario === "short" ? 0 : 100, isRetryableError: () => scenario === "retry", extractAndPersist },
      createSession, sendTextReply, sendCommandReply: vi.fn(),
    } as unknown as Parameters<typeof createSessionCommandHandlers>[0]);
    await handlers.handleNewOrResetCommand({ openId: "owner" }, { name: scenario === "reset" ? "reset" : "new", args: "" });
    if (scenario === "request" || scenario === "retry") {
      expect(events).toEqual(scenario === "retry" ? ["reply", "request", "request", "reply"] : ["reply", "request", "reply"]);
      expect(sendTextReply).toHaveBeenCalledTimes(2);
    } else {
      expect(extractAndPersist).toHaveBeenCalledTimes(scenario === "unavailable" ? 1 : 0);
      expect(sendTextReply).toHaveBeenCalledTimes(["unconfigured", "unavailable"].includes(scenario) ? 1 : 0);
    }
    expect(createSession).toHaveBeenCalledTimes(scenario === "unconfigured" ? 0 : 1);
  });

  it("blocks new session creation until confirmation finishes and passes the originating session ID", async () => {
    let finish!: (value: { status: "answered"; selectedIndices: number[] }) => void;
    const pending = new Promise<{ status: "answered"; selectedIndices: number[] }>((resolve) => { finish = resolve; });
    const confirmMemoryChanges = vi.fn(() => pending);
    const createSession = vi.fn(async () => ({ activeSessionId: "new", piSession: {} }));
    const extractAndPersist = vi.fn(async (input) => {
      expect(input.sessionId).toBe("origin");
      const decision = await input.confirmChanges([{ kind: "added", section: "偏好", text: "candidate" }]);
      expect(decision.selectedIndices).toEqual([0]);
      return { status: "changed", changes: [{ kind: "added", section: "偏好", text: "candidate" }], reason: "r", rawOutput: "raw" };
    });
    const handlers = createSessionCommandHandlers({
      isConversationLocked: () => false,
      getActiveSession: async () => ({ activeSessionId: "origin", piSession: {} }),
      getWorkspaceDir: () => "/test",
      memorySettingsStore: { readMemorySettings: async () => ({ enabled: true, model: { provider: "test", id: "memory" } }) },
      memoryService: { countVisibleUserTextChars: () => 100, isRetryableError: () => false, extractAndPersist },
      confirmMemoryChanges, createSession, sendTextReply: vi.fn(), sendCommandReply: vi.fn(),
    } as unknown as Parameters<typeof createSessionCommandHandlers>[0]);
    const running = handlers.handleNewOrResetCommand({ openId: "owner" }, { name: "new", args: "" });
    await vi.waitFor(() => expect(confirmMemoryChanges).toHaveBeenCalledOnce());
    expect(createSession).not.toHaveBeenCalled();
    finish({ status: "answered", selectedIndices: [0] });
    await running;
    expect(createSession).toHaveBeenCalledOnce();
  });

  it.each(["changed", "unchanged", "invalid", "unavailable"])("reports %s and still creates a new session", async (scenario) => {
    const rawOutput = `model-payload-${scenario}`;
    const reason = `model-reason-${scenario}`;
    const changes = Array.from({ length: 5 }, (_, index) => ({ kind: "added", section: "偏好", text: `sample-change-${index}` }));
    const sendTextReply = vi.fn();
    const createSession = vi.fn(async () => ({ activeSessionId: "new-session", piSession: {} }));
    const extractAndPersist = vi.fn(async () => {
      if (scenario === "invalid") throw new MemoryExtractionError(rawOutput, new Error("invalid-result"));
      if (scenario === "unavailable") throw new Error("request-failed-test");
      return { status: scenario, changes: scenario === "changed" ? changes : [], reason, rawOutput };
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
    expect(payload).not.toContain(rawOutput);
    if (scenario === "changed") {
      for (const change of changes) expect(payload).toContain(change.text);
    }
    if (scenario === "unchanged") expect(payload).toContain(reason);
    expect(extractAndPersist).toHaveBeenCalledOnce();
  });
});
