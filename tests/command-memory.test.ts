import { describe, expect, it, vi } from "vitest";
import { SUPER_ADMIN_OPEN_ID } from "../src/app/access-control.js";
import { createCommandService } from "../src/app/command-service.js";

const p2pTarget = {
  kind: "p2p",
  key: SUPER_ADMIN_OPEN_ID,
  receiveIdType: "open_id",
  receiveId: SUPER_ADMIN_OPEN_ID,
} as const;

function createDeps(input: {
  userTextChars?: number;
  memorySettings?: { enabled: boolean; model: { provider: string; id: string } | undefined } | null;
  extraction?: ReturnType<typeof vi.fn>;
  selection?: { status: "answered"; selected: string } | { status: "cancelled" | "timeout" | "aborted" };
} = {}) {
  const oldSession = { sessionManager: { getBranch: vi.fn(() => []) } };
  const getOrCreateActiveSession = vi.fn().mockResolvedValue({ activeSessionId: "old", piSession: oldSession });
  const createNewSession = vi.fn().mockResolvedValue({
    activeSessionId: "new",
    piSession: { model: { provider: "cpa", id: "chat-model" } },
  });
  const sendTextMessage = vi.fn().mockResolvedValue("om_reply");
  const sendRenderedMessage = vi.fn().mockResolvedValue(undefined);
  const extractAndPersist = input.extraction ?? vi.fn().mockResolvedValue({ status: "unchanged", changes: [] });
  const readMemorySettings = vi.fn().mockResolvedValue(
    input.memorySettings === undefined
      ? { enabled: true, model: { provider: "cpa", id: "memory-model" } }
      : input.memorySettings,
  );
  const writeMemorySettings = vi.fn().mockResolvedValue(undefined);
  const selectMemoryModel = vi.fn().mockResolvedValue(
    input.selection ?? { status: "answered", selected: "cpa/memory-model" },
  );

  const service = createCommandService({
    config: {
      TEXT_CHUNK_LIMIT: 2000,
      CRON_DEFAULT_TZ: "Asia/Shanghai",
      FEISHU_AUDIO_TRANSCRIBE_DOUBAO_API_KEY: "",
      DATA_DIR: "/tmp/pi-gateway-test",
    },
    messenger: { sendTextMessage, sendRenderedMessage },
    sessionService: {
      getOrCreateActiveSession,
      createNewSession,
      listSessions: vi.fn(),
      resumeSession: vi.fn(),
    },
    userStateStore: { readUserState: vi.fn(), writeUserState: vi.fn() },
    workspaceService: { getUserWorkspaceDir: vi.fn(() => "/tmp/workspace") },
    runtimeState: {
      isLocked: vi.fn(() => false),
      hasActiveLocks: vi.fn(() => false),
      beginRestartDrain: vi.fn(() => "started"),
      cancelRestartDrain: vi.fn(),
      requestStop: vi.fn(),
    },
    restartService: { restartGateway: vi.fn() },
    listAvailableModels: vi.fn().mockResolvedValue([
      { order: 1, provider: "cpa", id: "memory-model", label: "cpa/memory-model", model: {} },
    ]),
    findAvailableModel: vi.fn().mockResolvedValue({
      order: 1,
      provider: "cpa",
      id: "memory-model",
      label: "cpa/memory-model",
      model: {},
    }),
    memoryService: {
      countVisibleUserTextChars: vi.fn(() => input.userTextChars ?? 50),
      extractAndPersist,
    },
    memorySettingsStore: { readMemorySettings, writeMemorySettings },
    selectMemoryModel,
  });

  return {
    service,
    createNewSession,
    getOrCreateActiveSession,
    extractAndPersist,
    readMemorySettings,
    writeMemorySettings,
    selectMemoryModel,
    sendTextMessage,
    sendRenderedMessage,
  };
}

describe("/new memory flow", () => {
  it("49 字直接创建新会话，不读取记忆模型配置", async () => {
    const deps = createDeps({ userTextChars: 49 });

    await deps.service.handleBridgeCommand(
      { openId: SUPER_ADMIN_OPEN_ID },
      { name: "new", args: "" },
      p2pTarget,
    );

    expect(deps.readMemorySettings).not.toHaveBeenCalled();
    expect(deps.extractAndPersist).not.toHaveBeenCalled();
    expect(deps.createNewSession).toHaveBeenCalledTimes(1);
  });

  it("50 字且未配置模型时阻止创建新会话", async () => {
    const deps = createDeps({ userTextChars: 50, memorySettings: null });

    await deps.service.handleBridgeCommand(
      { openId: SUPER_ADMIN_OPEN_ID },
      { name: "new", args: "" },
      p2pTarget,
    );

    expect(deps.createNewSession).not.toHaveBeenCalled();
    expect(deps.extractAndPersist).not.toHaveBeenCalled();
  });

  it("提炼成功后才创建新会话", async () => {
    const order: string[] = [];
    const extraction = vi.fn(async () => {
      order.push("memory");
      return { status: "changed" as const, changes: [] };
    });
    const deps = createDeps({ userTextChars: 50, extraction });
    deps.createNewSession.mockImplementation(async () => {
      order.push("new");
      return { activeSessionId: "new", piSession: { model: { provider: "cpa", id: "chat-model" } } };
    });

    await deps.service.handleBridgeCommand(
      { openId: SUPER_ADMIN_OPEN_ID },
      { name: "new", args: "" },
      p2pTarget,
    );

    expect(order).toEqual(["memory", "new"]);
  });

  it("记忆有变化时发送一条更新消息", async () => {
    const extraction = vi.fn().mockResolvedValue({
      status: "changed",
      changes: [{ kind: "added", section: "偏好", text: "偏好简洁回复。" }],
    });
    const deps = createDeps({ userTextChars: 50, extraction });

    await deps.service.handleBridgeCommand(
      { openId: SUPER_ADMIN_OPEN_ID },
      { name: "new", args: "" },
      p2pTarget,
    );

    expect(deps.sendTextMessage).toHaveBeenCalledTimes(1);
    expect(deps.createNewSession).toHaveBeenCalledTimes(1);
  });

  it("记忆无变化时不发送更新消息", async () => {
    const deps = createDeps({ userTextChars: 50 });

    await deps.service.handleBridgeCommand(
      { openId: SUPER_ADMIN_OPEN_ID },
      { name: "new", args: "" },
      p2pTarget,
    );

    expect(deps.sendTextMessage).not.toHaveBeenCalled();
    expect(deps.createNewSession).toHaveBeenCalledTimes(1);
  });

  it("提炼连续失败两次后提示并继续创建新会话", async () => {
    const extraction = vi.fn().mockRejectedValue(new Error("model failed"));
    const deps = createDeps({ userTextChars: 50, extraction });

    await deps.service.handleBridgeCommand(
      { openId: SUPER_ADMIN_OPEN_ID },
      { name: "new", args: "" },
      p2pTarget,
    );

    expect(extraction).toHaveBeenCalledTimes(2);
    expect(deps.createNewSession).toHaveBeenCalledTimes(1);
    expect(deps.sendTextMessage).toHaveBeenCalledTimes(1);
  });

  it("记忆开关关闭时 /new 跳过提取直接创建新会话", async () => {
    const deps = createDeps({ userTextChars: 50, memorySettings: { enabled: false, model: { provider: "cpa", id: "memory-model" } } });

    await deps.service.handleBridgeCommand(
      { openId: SUPER_ADMIN_OPEN_ID },
      { name: "new", args: "" },
      p2pTarget,
    );

    expect(deps.extractAndPersist).not.toHaveBeenCalled();
    expect(deps.createNewSession).toHaveBeenCalledTimes(1);
    expect(deps.sendTextMessage).not.toHaveBeenCalled();
  });
});

describe("/settings memory", () => {
  it("memory off 写入全局开关且保留模型配置", async () => {
    const deps = createDeps();

    await deps.service.handleBridgeCommand(
      { openId: SUPER_ADMIN_OPEN_ID },
      { name: "settings", args: "memory off" },
      p2pTarget,
    );

    expect(deps.writeMemorySettings).toHaveBeenCalledWith({
      enabled: false,
      model: { provider: "cpa", id: "memory-model" },
    });
  });

  it("memory on 重新开启全局开关", async () => {
    const deps = createDeps({ memorySettings: { enabled: false, model: { provider: "cpa", id: "memory-model" } } });

    await deps.service.handleBridgeCommand(
      { openId: SUPER_ADMIN_OPEN_ID },
      { name: "settings", args: "memory on" },
      p2pTarget,
    );

    expect(deps.writeMemorySettings).toHaveBeenCalledWith({
      enabled: true,
      model: { provider: "cpa", id: "memory-model" },
    });
  });

  it("memory 无参数时只查询状态不写入", async () => {
    const deps = createDeps();

    await deps.service.handleBridgeCommand(
      { openId: SUPER_ADMIN_OPEN_ID },
      { name: "settings", args: "memory" },
      p2pTarget,
    );

    expect(deps.writeMemorySettings).not.toHaveBeenCalled();
    expect(deps.sendRenderedMessage).toHaveBeenCalledTimes(1);
  });
});

describe("/model memory", () => {
  it("不带参数时打开选择器并保存选择结果", async () => {
    const deps = createDeps();

    await deps.service.handleBridgeCommand(
      { openId: SUPER_ADMIN_OPEN_ID },
      { name: "model", args: "memory" },
      p2pTarget,
    );

    expect(deps.selectMemoryModel).toHaveBeenCalledWith(expect.objectContaining({
      identity: { openId: SUPER_ADMIN_OPEN_ID },
      models: [expect.objectContaining({ label: "cpa/memory-model" })],
      currentModel: { provider: "cpa", id: "memory-model" },
    }));
    expect(deps.writeMemorySettings).toHaveBeenCalledWith({
      enabled: true,
      model: { provider: "cpa", id: "memory-model" },
    });
  });

  it("取消选择时不修改记忆模型", async () => {
    const deps = createDeps({ selection: { status: "cancelled" } });

    await deps.service.handleBridgeCommand(
      { openId: SUPER_ADMIN_OPEN_ID },
      { name: "model", args: "memory" },
      p2pTarget,
    );

    expect(deps.writeMemorySettings).not.toHaveBeenCalled();
  });

  it("Super Admin 私聊仍可用显式参数保存独立记忆模型且不切换当前会话模型", async () => {
    const deps = createDeps();

    await deps.service.handleBridgeCommand(
      { openId: SUPER_ADMIN_OPEN_ID },
      { name: "model", args: "memory 1" },
      p2pTarget,
    );

    expect(deps.writeMemorySettings).toHaveBeenCalledWith({
      enabled: true,
      model: { provider: "cpa", id: "memory-model" },
    });
    expect(deps.getOrCreateActiveSession).not.toHaveBeenCalled();
  });
});
