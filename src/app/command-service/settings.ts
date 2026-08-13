import type { ConversationTarget } from "../../conversation.js";
import type { RuntimeConfigStore } from "../runtime-config.js";
import type { UserIdentity, UserState } from "../../types.js";
import { handleBridgeCommand, type BridgeCommand } from "../commands.js";
import {
  getCurrentModelLabel,
  getCurrentThinkingLevel,
} from "./helpers.js";
import {
  parseOnOffArgs,
  parseSettingsArgs,
  parseSttProviderArgs,
} from "./parsers.js";
import type { CommandOptionSelector, CommandReplySender, TargetStateAccess } from "./types.js";
import type { MemorySettingsStore } from "../../storage/memory-settings.js";

interface SettingsCommandHandlersDeps extends TargetStateAccess {
  doubaoApiKey: string;
  memorySettingsStore?: Pick<MemorySettingsStore, "readMemorySettings" | "writeMemorySettings">;
  runtimeConfig?: Pick<
    RuntimeConfigStore,
    | "getStreamingEnabled"
    | "setAudioTranscribeProvider"
    | "setStreamingEnabled"
    | "enableProcessingReaction"
    | "disableProcessingReaction"
    | "getAudioTranscribeProvider"
    | "getProcessingReactionType"
  >;
  selectCommandOption?: CommandOptionSelector;
  sendTextReply: CommandReplySender;
  sendCommandReply: CommandReplySender;
}

export function createSettingsCommandHandlers(deps: SettingsCommandHandlersDeps) {
  async function handleSettingsCommand(
    identity: UserIdentity,
    command: BridgeCommand,
    conversationTarget?: ConversationTarget,
  ): Promise<void> {
    const openId = identity.openId;
    const parsed = parseSettingsArgs(command.args);
    if (parsed.error) {
      await deps.sendTextReply(identity, conversationTarget, parsed.error);
      return;
    }

    const sessionState = await deps.getActiveSession(identity, conversationTarget);
    const userState = (await deps.readTargetState(identity, conversationTarget)) ?? {
      activeSessionId: sessionState.activeSessionId,
      piSessionFile: sessionState.piSession.sessionFile ?? undefined,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastActiveAt: new Date().toISOString(),
    } satisfies UserState;

    if (parsed.kind === "select-think") {
      if (!deps.selectCommandOption) {
        await deps.sendTextReply(identity, conversationTarget, "当前环境不支持这个命令。");
        return;
      }
      const currentThinkingLevel = userState.thinkingLevel ?? getCurrentThinkingLevel(sessionState.piSession) ?? "off";
      const selection = await deps.selectCommandOption({
        identity,
        conversationTarget,
        commandName: "settings",
        permissionArgs: "think high",
        title: "推理强度",
        question: `当前推理强度：${currentThinkingLevel}\n请选择推理强度。`,
        placeholder: "选择推理强度",
        options: ["off", "minimal", "low", "medium", "high", "xhigh", "max"].map((level) => ({
          label: level,
          value: `think ${level}`,
        })),
      });
      if (selection.status !== "answered" || !selection.selected) return;
      await handleSettingsCommand(identity, { name: "settings", args: selection.selected }, conversationTarget);
      return;
    }

    if (parsed.kind === "show") {
      const memorySettings = deps.memorySettingsStore
        ? await deps.memorySettingsStore.readMemorySettings()
        : null;
      const reply = handleBridgeCommand(command, {
        openId,
        currentModel: getCurrentModelLabel(sessionState.piSession),
        currentThinkingLevel: userState.thinkingLevel ?? getCurrentThinkingLevel(sessionState.piSession),
        streamingEnabled: userState.streamingEnabled ?? deps.runtimeConfig?.getStreamingEnabled() ?? false,
        memoryEnabled: memorySettings?.enabled ?? true,
      });
      await deps.sendCommandReply(identity, conversationTarget, reply);
      return;
    }

    if (parsed.kind === "memory") {
      if (!deps.memorySettingsStore) {
        await deps.sendTextReply(identity, conversationTarget, "当前环境不支持这个命令。");
        return;
      }
      const current = await deps.memorySettingsStore.readMemorySettings();
      const enabled = parsed.enabled ?? current?.enabled ?? true;
      if (parsed.enabled === undefined) {
        await deps.sendCommandReply(
          identity,
          conversationTarget,
          `🧠 跨会话记忆：${enabled ? "开启" : "关闭"}\n\n开启：/settings memory on\n关闭：/settings memory off`,
        );
        return;
      }
      await deps.memorySettingsStore.writeMemorySettings({
        enabled,
        model: current?.model,
      });
      await deps.sendCommandReply(
        identity,
        conversationTarget,
        `✅ 已${enabled ? "开启" : "关闭"}跨会话记忆提取（全局生效，新会话时${enabled ? "重新提炼" : "不再提炼"}记忆）。`,
      );
      return;
    }

    if (parsed.kind === "edit") {
      if (!deps.selectCommandOption) {
        await deps.sendTextReply(identity, conversationTarget, "这里不能打开当前会话设置，请使用 /settings think 或 /settings stream 直接修改。");
        return;
      }
      const currentThinkingLevel = userState.thinkingLevel ?? getCurrentThinkingLevel(sessionState.piSession);
      const currentStreamingEnabled = userState.streamingEnabled ?? deps.runtimeConfig?.getStreamingEnabled() ?? false;
      const selection = await deps.selectCommandOption({
        identity,
        conversationTarget,
        commandName: "settings",
        permissionArgs: "think high",
        title: "当前会话设置",
        question: `推理强度：${currentThinkingLevel}\n流式回复：${currentStreamingEnabled ? "on" : "off"}\n请选择要修改的设置。`,
        placeholder: "选择设置",
        options: [
          ...(["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const).map((level) => ({
            label: `推理强度：${level}`,
            value: `think ${level}`,
          })),
          { label: "流式回复：开启", value: "stream on" },
          { label: "流式回复：关闭", value: "stream off" },
        ],
      });
      if (selection.status !== "answered" || !selection.selected) return;
      await handleSettingsCommand(identity, { name: "settings", args: selection.selected }, conversationTarget);
      return;
    }

    if (parsed.kind === "think") {
      userState.thinkingLevel = parsed.level;
      userState.updatedAt = new Date().toISOString();
      await deps.writeTargetState(identity, conversationTarget, userState);
      sessionState.piSession.setThinkingLevel!(parsed.level);
      const effectiveThinkingLevel = getCurrentThinkingLevel(sessionState.piSession);
      const reply = handleBridgeCommand(command, {
        openId,
        currentModel: getCurrentModelLabel(sessionState.piSession),
        currentThinkingLevel: effectiveThinkingLevel,
        requestedThinkingLevel: parsed.level,
        effectiveThinkingLevel,
      });
      await deps.sendCommandReply(identity, conversationTarget, reply);
      return;
    }

    if (parsed.kind !== "stream") {
      await deps.sendTextReply(identity, conversationTarget, "settings 参数解析失败。");
      return;
    }

    userState.streamingEnabled = parsed.enabled;
    userState.updatedAt = new Date().toISOString();
    await deps.writeTargetState(identity, conversationTarget, userState);
    const reply = handleBridgeCommand(command, {
      openId,
      streamingEnabled: parsed.enabled,
    });
    await deps.sendCommandReply(identity, conversationTarget, reply);
  }

  async function handleSttCommand(
    identity: UserIdentity,
    command: BridgeCommand,
    conversationTarget?: ConversationTarget,
  ): Promise<void> {
    if (!deps.runtimeConfig) {
      await deps.sendTextReply(identity, conversationTarget, "当前环境不支持这个命令。");
      return;
    }

    const argText = command.args.trim();
    if (!argText) {
      await deps.sendCommandReply(
        identity,
        conversationTarget,
        `🎙️ 当前语音转写方式：${deps.runtimeConfig.getAudioTranscribeProvider()}\n\n修改：/stt edit`,
      );
      return;
    }

    if (argText.toLowerCase() === "edit") {
      if (!deps.selectCommandOption) {
        await deps.sendTextReply(identity, conversationTarget, "这里不能打开语音转写设置，请使用 /stt provider <名称> 直接修改。");
        return;
      }
      const selection = await deps.selectCommandOption({
        identity,
        conversationTarget,
        commandName: "stt",
        title: "语音转写方式",
        question: `当前 provider：${deps.runtimeConfig.getAudioTranscribeProvider()}`,
        placeholder: "选择 provider",
        options: [
          { label: "Whisper", value: "provider whisper" },
          { label: "SenseVoice", value: "provider sensevoice" },
          { label: "豆包", value: "provider doubao" },
        ],
      });
      if (selection.status !== "answered" || !selection.selected) return;
      await handleSttCommand(identity, { name: "stt", args: selection.selected }, conversationTarget);
      return;
    }

    const parsed = parseSttProviderArgs(command.args);
    if (parsed.error) {
      await deps.sendTextReply(identity, conversationTarget, parsed.error);
      return;
    }

    if (!parsed.provider) {
      await deps.sendTextReply(identity, conversationTarget, "语音转写 provider 解析失败。");
      return;
    }

    if (parsed.provider === "doubao" && !deps.doubaoApiKey.trim()) {
      await deps.sendTextReply(
        identity,
        conversationTarget,
        "当前 .env 里没配置 FEISHU_AUDIO_TRANSCRIBE_DOUBAO_API_KEY，不能切到 doubao。",
      );
      return;
    }

    deps.runtimeConfig.setAudioTranscribeProvider(parsed.provider);
    await deps.sendCommandReply(identity, conversationTarget, `✅ 语音转写已切到 ${parsed.provider}。`);
  }

  async function handleStreamCommand(
    identity: UserIdentity,
    command: BridgeCommand,
    conversationTarget?: ConversationTarget,
  ): Promise<void> {
    if (!deps.runtimeConfig) {
      await deps.sendTextReply(identity, conversationTarget, "当前环境不支持这个命令。");
      return;
    }

    const argText = command.args.trim();
    if (!argText) {
      await deps.sendCommandReply(
        identity,
        conversationTarget,
        `🌊 默认流式回复：${deps.runtimeConfig.getStreamingEnabled() ? "开启" : "关闭"}\n\n修改：/stream edit`,
      );
      return;
    }

    if (argText.toLowerCase() === "edit") {
      if (!deps.selectCommandOption) {
        await deps.sendTextReply(identity, conversationTarget, "这里不能打开流式回复设置，请使用 /stream on|off 直接修改。");
        return;
      }
      const selection = await deps.selectCommandOption({
        identity,
        conversationTarget,
        commandName: "stream",
        title: "默认流式回复",
        question: `当前状态：${deps.runtimeConfig.getStreamingEnabled() ? "开启" : "关闭"}`,
        placeholder: "选择状态",
        options: [
          { label: "开启", value: "on" },
          { label: "关闭", value: "off" },
        ],
      });
      if (selection.status !== "answered" || !selection.selected) return;
      await handleStreamCommand(identity, { name: "stream", args: selection.selected }, conversationTarget);
      return;
    }

    const parsed = parseOnOffArgs(command.args, "stream");
    if (parsed.error) {
      await deps.sendTextReply(identity, conversationTarget, parsed.error);
      return;
    }

    if (parsed.enabled === undefined) {
      await deps.sendTextReply(identity, conversationTarget, "stream 开关解析失败。");
      return;
    }

    deps.runtimeConfig.setStreamingEnabled(parsed.enabled);
    const action = parsed.enabled ? "开启" : "关闭";
    await deps.sendCommandReply(identity, conversationTarget, `✅ 已${action}流式回复。`);
  }

  async function handleReactionCommand(
    identity: UserIdentity,
    command: BridgeCommand,
    conversationTarget?: ConversationTarget,
  ): Promise<void> {
    if (!deps.runtimeConfig) {
      await deps.sendTextReply(identity, conversationTarget, "当前环境不支持这个命令。");
      return;
    }

    const argText = command.args.trim();
    if (!argText) {
      await deps.sendCommandReply(
        identity,
        conversationTarget,
        `😊 处理中表情反馈：${deps.runtimeConfig.getProcessingReactionType() ? "开启" : "关闭"}\n\n修改：/reaction edit`,
      );
      return;
    }

    if (argText.toLowerCase() === "edit") {
      if (!deps.selectCommandOption) {
        await deps.sendTextReply(identity, conversationTarget, "这里不能打开表情反馈设置，请使用 /reaction on|off 直接修改。");
        return;
      }
      const selection = await deps.selectCommandOption({
        identity,
        conversationTarget,
        commandName: "reaction",
        title: "处理中 reaction",
        question: `当前状态：${deps.runtimeConfig.getProcessingReactionType() ? "开启" : "关闭"}`,
        placeholder: "选择状态",
        options: [
          { label: "开启", value: "on" },
          { label: "关闭", value: "off" },
        ],
      });
      if (selection.status !== "answered" || !selection.selected) return;
      await handleReactionCommand(identity, { name: "reaction", args: selection.selected }, conversationTarget);
      return;
    }

    const parsed = parseOnOffArgs(command.args, "reaction");
    if (parsed.error) {
      await deps.sendTextReply(identity, conversationTarget, parsed.error);
      return;
    }

    if (!parsed.enabled) {
      deps.runtimeConfig.disableProcessingReaction();
      await deps.sendCommandReply(identity, conversationTarget, "✅ 已关闭处理中 reaction。");
      return;
    }

    const reactionType = deps.runtimeConfig.enableProcessingReaction();
    if (!reactionType) {
      await deps.sendTextReply(
        identity,
        conversationTarget,
        "当前 .env 里没配置 FEISHU_PROCESSING_REACTION_TYPE，不能开启 reaction。",
      );
      return;
    }

    await deps.sendCommandReply(identity, conversationTarget, `✅ 已开启处理中 reaction，表情继续使用 .env 里的 ${reactionType}。`);
  }

  return {
    handleSettingsCommand,
    handleSttCommand,
    handleStreamCommand,
    handleReactionCommand,
  };
}
