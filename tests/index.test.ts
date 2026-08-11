import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const client = { tag: "feishu-client" };
  const startMessageConnection = vi.fn().mockResolvedValue(undefined);
  const modelRegistry = {
    getAvailable: vi.fn(() => [{ provider: "pi", id: "model-1" }]),
    find: vi.fn(),
    getApiKeyAndHeaders: vi.fn(),
  };
  const modelRouter = { route: vi.fn() };
  const adminServer = {
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
    getUrl: vi.fn(() => "http://127.0.0.1:8787/admin/"),
  };
  const p2pSettingsStore = {
    readP2PRoutingConfig: vi.fn().mockResolvedValue(null),
    writeP2PRoutingConfig: vi.fn().mockResolvedValue(undefined),
  };

  return {
    client,
    modelRegistry,
    modelRouter,
    startMessageConnection,
    resolveFeishuBotOpenId: vi.fn().mockResolvedValue("ou_bot_1"),
    ensureDir: vi.fn().mockResolvedValue(undefined),
    setLogLevel: vi.fn(),
    logger: {
      info: vi.fn(),
      error: vi.fn(),
      warn: vi.fn(),
      debug: vi.fn(),
    },
    createPiRuntime: vi.fn(() => ({
      getModelRegistry: () => modelRegistry,
    })),
    createFeishuConnection: vi.fn(() => ({
      client,
      startMessageConnection,
    })),
    createFeishuMessageReader: vi.fn(() => vi.fn()),
    createFeishuResourceDownloader: vi.fn(() => vi.fn()),
    createFeishuMessenger: vi.fn(() => ({
      sendFeishuMessage: vi.fn().mockResolvedValue("om_1"),
      sendTextMessage: vi.fn(),
      sendRenderedMessage: vi.fn(),
      addProcessingReaction: vi.fn(),
      removeReaction: vi.fn(),
    })),
    createPromptRunner: vi.fn(() => ({
      promptSession: vi.fn(),
    })),
    cronRunner: { tag: "cron-runner" },
    cronService: {
      start: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn().mockResolvedValue(undefined),
      isEnabled: vi.fn(() => true),
      getDefaultTimezone: vi.fn(() => "Asia/Shanghai"),
      listJobs: vi.fn(),
      addJob: vi.fn(),
      setJobEnabled: vi.fn(),
      removeJob: vi.fn(),
      runJobNow: vi.fn(),
    },
    createCronRunner: vi.fn(() => ({ tag: "cron-runner" })),
    createCronService: vi.fn(() => ({
      start: mocks.cronService.start,
      stop: mocks.cronService.stop,
      isEnabled: mocks.cronService.isEnabled,
      getDefaultTimezone: mocks.cronService.getDefaultTimezone,
      listJobs: mocks.cronService.listJobs,
      addJob: mocks.cronService.addJob,
      setJobEnabled: mocks.cronService.setJobEnabled,
      removeJob: mocks.cronService.removeJob,
      runJobNow: mocks.cronService.runJobNow,
    })),
    createCronTaskExtension: vi.fn(() => "cron-extension-factory"),
    createAliyunTtsExtension: vi.fn(() => "aliyun-tts-extension-factory"),
    aliyunTtsEnabled: true,
    createGrokSearchExtension: vi.fn(() => "grok-search-extension-factory"),
    grokSearchEnabled: true,
    grokSearchApiKey: "grok-key",
    adminEnabled: false,
    createSkillStatsStore: vi.fn(() => "skill-stats-store"),
    createMemorySettingsStore: vi.fn(() => "memory-settings-store"),
    createMemoryService: vi.fn(() => "memory-service"),
    createFeishuMemoryModelSelector: vi.fn(() => ({ select: vi.fn() })),
    createFeishuCommandSelector: vi.fn(() => ({ select: vi.fn() })),
    createSkillStatsExtension: vi.fn(() => "skill-stats-extension-factory"),
    createSessionService: vi.fn(() => ({
      disposeAllSessions: vi.fn(),
      getOrCreateActiveSession: vi.fn(),
      touchSession: vi.fn(),
    })),
    createCommandService: vi.fn(() => ({
      handleBridgeCommand: vi.fn(),
    })),
    createRestartService: vi.fn(() => ({
      restartGateway: vi.fn(),
    })),
    signalRestartReadyIfNeeded: vi.fn().mockResolvedValue(undefined),
    notifyRestartReadyIfNeeded: vi.fn().mockResolvedValue(undefined),
    createPromptService: vi.fn(() => ({
      handleUserPrompt: vi.fn(),
    })),
    createModelRouter: vi.fn(() => modelRouter),
    createMessageRouter: vi.fn(() => ({
      handleFeishuMessage: vi.fn(),
    })),
    adminServer,
    createAdminServer: vi.fn(() => adminServer),
    createRuntimeStateStore: vi.fn(() => ({
      clearAllState: vi.fn(),
      isDuplicate: vi.fn(),
      isLocked: vi.fn(),
      acquireLock: vi.fn(),
      releaseLock: vi.fn(),
    })),
    createGroupSettingsStore: vi.fn(() => ({})),
    p2pSettingsStore,
    createP2PSettingsStore: vi.fn(() => p2pSettingsStore),
    createUserStateStore: vi.fn(() => ({})),
    createWorkspaceService: vi.fn(() => ({
      getUserWorkspaceDir: vi.fn(),
    })),
    setQuotedMessageDataDir: vi.fn(),
  };
});

vi.mock("../src/config.js", () => ({
  loadConfig: () => ({
    FEISHU_DOMAIN: "feishu",
    FEISHU_APP_ID: "app-id",
    FEISHU_APP_SECRET: "app-secret",
    FEISHU_PROCESSING_REACTION_TYPE: "SMILE",
    STREAMING_ENABLED: true,
    TEXT_CHUNK_LIMIT: 2000,
    FEISHU_AUDIO_TRANSCRIBE_PROVIDER: "whisper",
    FEISHU_AUDIO_TRANSCRIBE_SCRIPT: "/tmp/transcribe.sh",
    FEISHU_AUDIO_TRANSCRIBE_LANGUAGE: "zh",
    FEISHU_AUDIO_TRANSCRIBE_SENSEVOICE_PYTHON: "/tmp/.venv-sensevoice/bin/python",
    FEISHU_AUDIO_TRANSCRIBE_SENSEVOICE_MODEL: "iic/SenseVoiceSmall",
    FEISHU_AUDIO_TRANSCRIBE_SENSEVOICE_DEVICE: "cpu",
    FEISHU_AUDIO_TRANSCRIBE_DOUBAO_API_KEY: "",
    DASHSCOPE_API_KEY: "dashscope-key",
    GROK_SEARCH_ENABLED: mocks.grokSearchEnabled,
    GROK_SEARCH_API_KEY: mocks.grokSearchApiKey,
    GROK_SEARCH_BASE_URL: "https://grok.test",
    GROK_SEARCH_MODEL: "grok-search-model",
    ALIYUN_TTS_ENABLED: mocks.aliyunTtsEnabled,
    ALIYUN_TTS_BASE_URL: "https://dashscope.test/api/v1",
    ALIYUN_TTS_MODEL: "cosyvoice-v3-flash",
    ALIYUN_TTS_VOICE: "longlaoyi_v3",
    ALIYUN_TTS_FORMAT: "mp3",
    ALIYUN_TTS_SAMPLE_RATE: 24000,
    FEISHU_BOT_OPEN_ID: undefined,
    DATA_DIR: "/tmp/pi-gateway-data",
    PI_WORKSPACE_ROOT: "/tmp/pi-gateway-workspace",
    PI_DISABLE_GLOBAL_AGENTS: true,
    PI_GATEWAY_AGENTS_FILE: "/tmp/pi-gateway-agents.md",
    CRON_ENABLED: true,
    CRON_DEFAULT_TZ: "Asia/Shanghai",
    CRON_JOB_TIMEOUT_MS: 30000,
    ADMIN_ENABLED: mocks.adminEnabled,
    ADMIN_HOST: "127.0.0.1",
    ADMIN_PORT: 8787,
    ADMIN_PASSWORD: "test-password-123",
    ADMIN_SESSION_TTL_MS: 86400000,
    LOG_LEVEL: "info",
  }),
}));

vi.mock("../src/app/logger.js", () => ({
  setLogLevel: mocks.setLogLevel,
  logger: mocks.logger,
}));

vi.mock("../src/storage/files.js", () => ({
  ensureDir: mocks.ensureDir,
}));

vi.mock("../src/pi/runtime.js", () => ({
  createPiRuntime: mocks.createPiRuntime,
}));

vi.mock("../src/feishu/client.js", () => ({
  createFeishuConnection: mocks.createFeishuConnection,
}));

vi.mock("../src/feishu/bot-info.js", () => ({
  resolveFeishuBotOpenId: mocks.resolveFeishuBotOpenId,
}));

vi.mock("../src/feishu/inbound/resource.js", () => ({
  createFeishuResourceDownloader: mocks.createFeishuResourceDownloader,
}));

vi.mock("../src/feishu/inbound/message.js", () => ({
  createFeishuMessageReader: mocks.createFeishuMessageReader,
}));

vi.mock("../src/feishu/send.js", () => ({
  createFeishuMessenger: mocks.createFeishuMessenger,
}));

vi.mock("../src/pi/stream.js", () => ({
  createPromptRunner: mocks.createPromptRunner,
}));

vi.mock("../src/cron/runner.js", () => ({
  createCronRunner: mocks.createCronRunner,
}));

vi.mock("../src/cron/service.js", () => ({
  createCronService: mocks.createCronService,
}));

vi.mock("../src/pi/extensions/cron-task.js", () => ({
  createCronTaskExtension: mocks.createCronTaskExtension,
}));

vi.mock("../src/pi/extensions/aliyun-tts.js", () => ({
  createAliyunTtsExtension: mocks.createAliyunTtsExtension,
}));

vi.mock("../src/pi/extensions/grok-search.js", () => ({
  createGrokSearchExtension: mocks.createGrokSearchExtension,
}));

vi.mock("../src/pi/skill-stats.js", () => ({
  createSkillStatsStore: mocks.createSkillStatsStore,
}));

vi.mock("../src/storage/memory-settings.js", () => ({
  createMemorySettingsStore: mocks.createMemorySettingsStore,
}));

vi.mock("../src/pi/memory.js", () => ({
  createMemoryService: mocks.createMemoryService,
}));

vi.mock("../src/feishu/model-selector.js", () => ({
  createFeishuMemoryModelSelector: mocks.createFeishuMemoryModelSelector,
}));

vi.mock("../src/feishu/command-selector.js", () => ({
  createFeishuCommandSelector: mocks.createFeishuCommandSelector,
}));

vi.mock("../src/pi/extensions/skill-stats.js", () => ({
  createSkillStatsExtension: mocks.createSkillStatsExtension,
}));

vi.mock("../src/pi/sessions.js", () => ({
  createSessionService: mocks.createSessionService,
}));

vi.mock("../src/app/command-service.js", () => ({
  createCommandService: mocks.createCommandService,
}));

vi.mock("../src/app/restart.js", () => ({
  createRestartService: mocks.createRestartService,
  signalRestartReadyIfNeeded: mocks.signalRestartReadyIfNeeded,
  notifyRestartReadyIfNeeded: mocks.notifyRestartReadyIfNeeded,
}));

vi.mock("../src/app/prompt-service.js", () => ({
  createPromptService: mocks.createPromptService,
}));

vi.mock("../src/pi/model-routing.js", () => ({
  createModelRouter: mocks.createModelRouter,
}));

vi.mock("../src/app/router.js", () => ({
  createMessageRouter: mocks.createMessageRouter,
}));

vi.mock("../src/admin/server.js", () => ({
  createAdminServer: mocks.createAdminServer,
}));

vi.mock("../src/app/state.js", () => ({
  createRuntimeStateStore: mocks.createRuntimeStateStore,
}));

vi.mock("../src/storage/users.js", () => ({
  createUserStateStore: mocks.createUserStateStore,
}));

vi.mock("../src/storage/group-settings.js", () => ({
  createGroupSettingsStore: mocks.createGroupSettingsStore,
}));

vi.mock("../src/storage/p2p-settings.js", () => ({
  createP2PSettingsStore: mocks.createP2PSettingsStore,
}));

vi.mock("../src/storage/quoted-messages.js", () => ({
  setQuotedMessageDataDir: mocks.setQuotedMessageDataDir,
}));

vi.mock("../src/pi/workspace.js", () => ({
  createWorkspaceService: mocks.createWorkspaceService,
}));

describe("index wiring", () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.startMessageConnection.mockClear();
    mocks.ensureDir.mockClear();
    mocks.setLogLevel.mockClear();
    mocks.logger.info.mockClear();
    mocks.logger.error.mockClear();
    mocks.logger.warn.mockClear();
    mocks.logger.debug.mockClear();
    mocks.createPiRuntime.mockClear();
    mocks.createFeishuConnection.mockClear();
    mocks.resolveFeishuBotOpenId.mockClear();
    mocks.createFeishuMessageReader.mockClear();
    mocks.createFeishuResourceDownloader.mockClear();
    mocks.createFeishuMessenger.mockClear();
    mocks.createPromptRunner.mockClear();
    mocks.createCronRunner.mockClear();
    mocks.createCronService.mockClear();
    mocks.createCronTaskExtension.mockClear();
    mocks.createAliyunTtsExtension.mockClear();
    mocks.aliyunTtsEnabled = true;
    mocks.createGrokSearchExtension.mockClear();
    mocks.grokSearchEnabled = true;
    mocks.grokSearchApiKey = "grok-key";
    mocks.adminEnabled = false;
    mocks.createSkillStatsStore.mockClear();
    mocks.createMemorySettingsStore.mockClear();
    mocks.createMemoryService.mockClear();
    mocks.createFeishuMemoryModelSelector.mockClear();
    mocks.createSkillStatsExtension.mockClear();
    mocks.cronService.start.mockClear();
    mocks.cronService.stop.mockClear();
    mocks.createSessionService.mockClear();
    mocks.createCommandService.mockClear();
    mocks.createRestartService.mockClear();
    mocks.signalRestartReadyIfNeeded.mockClear();
    mocks.notifyRestartReadyIfNeeded.mockClear();
    mocks.createPromptService.mockClear();
    mocks.createModelRouter.mockClear();
    mocks.modelRouter.route.mockClear();
    mocks.modelRegistry.getAvailable.mockClear();
    mocks.createMessageRouter.mockClear();
    mocks.createAdminServer.mockClear();
    mocks.adminServer.start.mockClear();
    mocks.adminServer.stop.mockClear();
    mocks.adminServer.getUrl.mockClear();
    mocks.createRuntimeStateStore.mockClear();
    mocks.createGroupSettingsStore.mockClear();
    mocks.createP2PSettingsStore.mockClear();
    mocks.p2pSettingsStore.readP2PRoutingConfig.mockClear();
    mocks.p2pSettingsStore.writeP2PRoutingConfig.mockClear();
    mocks.createUserStateStore.mockClear();
    mocks.setQuotedMessageDataDir.mockClear();
    mocks.createWorkspaceService.mockClear();
  });

  it("启动时应把飞书资源下载器注入 prompt service", async () => {
    const downloadResource = vi.fn();
    const readQuotedMessage = vi.fn();
    mocks.createFeishuMessageReader.mockReturnValue(readQuotedMessage);
    mocks.createFeishuResourceDownloader.mockReturnValue(downloadResource);

    await import("../src/index.ts");

    await vi.waitFor(() => {
      expect(mocks.createPromptService).toHaveBeenCalledTimes(1);
    });

    expect(mocks.resolveFeishuBotOpenId).toHaveBeenCalledWith(mocks.client);
    expect(mocks.createFeishuMessageReader).toHaveBeenCalledWith(mocks.client);
    expect(mocks.createFeishuResourceDownloader).toHaveBeenCalledWith(mocks.client);
    expect(mocks.createPiRuntime).toHaveBeenCalledWith(
      expect.objectContaining({
        disableGlobalAgents: true,
        gatewayAgentsFile: "/tmp/pi-gateway-agents.md",
        extensionFactories: expect.arrayContaining([
          "cron-extension-factory",
          "aliyun-tts-extension-factory",
          "grok-search-extension-factory",
          "skill-stats-extension-factory",
        ]),
      }),
    );
    expect(mocks.createSkillStatsStore).toHaveBeenCalledWith("/tmp/pi-gateway-data");
    expect(mocks.createAliyunTtsExtension).toHaveBeenCalledWith({
      apiKey: "dashscope-key",
      baseUrl: "https://dashscope.test/api/v1",
      model: "cosyvoice-v3-flash",
      voice: "longlaoyi_v3",
      format: "mp3",
      sampleRate: 24000,
    });
    expect(mocks.createGrokSearchExtension).toHaveBeenCalledWith({
      apiKey: "grok-key",
      baseUrl: "https://grok.test",
      model: "grok-search-model",
    });
    expect(mocks.createGroupSettingsStore).toHaveBeenCalledWith("/tmp/pi-gateway-data");
    expect(mocks.createP2PSettingsStore).toHaveBeenCalledWith("/tmp/pi-gateway-data");
    expect(mocks.createCommandService.mock.calls[0]?.[0]?.p2pSettingsStore).toBe(
      mocks.p2pSettingsStore,
    );
    expect(mocks.createMessageRouter.mock.calls[0]?.[0]?.p2pSettingsStore).toBe(
      mocks.p2pSettingsStore,
    );
    expect(mocks.createMessageRouter.mock.calls[0]?.[0]?.config.FEISHU_BOT_OPEN_ID).toBe("ou_bot_1");
    expect(mocks.createSkillStatsExtension).toHaveBeenCalledWith("skill-stats-store");
    expect(mocks.createCommandService.mock.calls[0]?.[0]?.skillStatsStore).toBe("skill-stats-store");
    expect(mocks.createCronRunner).toHaveBeenCalledTimes(1);
    expect(mocks.createCronService).toHaveBeenCalledTimes(1);
    expect(mocks.cronService.start).toHaveBeenCalledTimes(1);
    expect(mocks.setQuotedMessageDataDir).toHaveBeenCalledWith("/tmp/pi-gateway-data");
    expect(mocks.createPromptService.mock.calls[0]?.[0]?.downloadResource).toBe(downloadResource);
    expect(mocks.createPromptService.mock.calls[0]?.[0]?.readQuotedMessage).toBe(readQuotedMessage);
    expect(mocks.createModelRouter).toHaveBeenCalledWith({ registry: mocks.modelRegistry });
    expect(mocks.createPromptService.mock.calls[0]?.[0]?.modelRouter).toBe(mocks.modelRouter);
    expect(mocks.startMessageConnection).toHaveBeenCalledTimes(1);
    expect(mocks.signalRestartReadyIfNeeded).toHaveBeenCalledTimes(1);
    expect(mocks.notifyRestartReadyIfNeeded).toHaveBeenCalledTimes(1);
    expect(mocks.logger.info).toHaveBeenCalledWith(
      "配置加载成功",
      expect.objectContaining({ aliyunTtsEnabled: true, grokSearchEnabled: true }),
    );
  });

  it("后台关闭时不应启动管理服务", async () => {
    await import("../src/index.ts");

    await vi.waitFor(() => {
      expect(mocks.startMessageConnection).toHaveBeenCalledTimes(1);
    });

    expect(mocks.createAdminServer).not.toHaveBeenCalled();
    expect(mocks.adminServer.start).not.toHaveBeenCalled();
  });

  it("后台启用时应启动管理服务", async () => {
    mocks.adminEnabled = true;

    await import("../src/index.ts");

    await vi.waitFor(() => {
      expect(mocks.adminServer.start).toHaveBeenCalledTimes(1);
    });

    expect(mocks.createAdminServer).toHaveBeenCalledTimes(1);
  });

  it("ALIYUN_TTS_ENABLED=false 时不应注册阿里云 TTS 扩展", async () => {
    mocks.aliyunTtsEnabled = false;

    await import("../src/index.ts");

    await vi.waitFor(() => {
      expect(mocks.createPiRuntime).toHaveBeenCalledTimes(1);
    });

    expect(mocks.createAliyunTtsExtension).not.toHaveBeenCalled();
    expect(mocks.createPiRuntime.mock.calls[0]?.[0]?.extensionFactories).toEqual(
      expect.not.arrayContaining(["aliyun-tts-extension-factory"]),
    );
  });

  it("GROK_SEARCH_ENABLED=false 时不应注册 Grok 搜索扩展", async () => {
    mocks.grokSearchEnabled = false;
    mocks.grokSearchApiKey = "";

    await import("../src/index.ts");

    await vi.waitFor(() => {
      expect(mocks.createPiRuntime).toHaveBeenCalledTimes(1);
    });

    expect(mocks.createGrokSearchExtension).not.toHaveBeenCalled();
    expect(mocks.createPiRuntime.mock.calls[0]?.[0]?.extensionFactories).toEqual(
      expect.not.arrayContaining(["grok-search-extension-factory"]),
    );
  });

  it("GROK_SEARCH_ENABLED=true 时应注册 Grok 搜索扩展", async () => {
    mocks.grokSearchEnabled = true;
    mocks.grokSearchApiKey = "";

    await import("../src/index.ts");

    await vi.waitFor(() => {
      expect(mocks.createPiRuntime).toHaveBeenCalledTimes(1);
    });

    expect(mocks.createGrokSearchExtension).toHaveBeenCalledWith({
      apiKey: "",
      baseUrl: "https://grok.test",
      model: "grok-search-model",
    });
    expect(mocks.createPiRuntime.mock.calls[0]?.[0]?.extensionFactories).toEqual(
      expect.arrayContaining(["grok-search-extension-factory"]),
    );
  });
});
