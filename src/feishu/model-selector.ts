import type { AvailableModelInfo } from "../pi/models.js";
import type { ModelPreference, UserIdentity } from "../types.js";
import {
  buildFeishuChoiceSelectCardContent,
  createFeishuChoiceRequestId,
  type FeishuChoiceOption,
} from "./choice-card.js";
import type { FeishuChoiceInteractionStore } from "./choice-interactions.js";
import type { FeishuMessenger } from "./send.js";

const MODEL_SELECTION_TIMEOUT_MS = 5 * 60 * 1000;

type MemoryModelSelectionResult =
  | { status: "answered"; selected: string }
  | { status: "cancelled" | "timeout" | "aborted" };

export interface FeishuMemoryModelSelector {
  select(input: {
    identity: UserIdentity;
    models: AvailableModelInfo[];
    currentModel?: ModelPreference;
  }): Promise<MemoryModelSelectionResult>;
}

export function createFeishuMemoryModelSelector(
  messenger: Pick<FeishuMessenger, "sendFeishuMessage">,
  choiceStore: Pick<FeishuChoiceInteractionStore, "waitForChoice">,
): FeishuMemoryModelSelector {
  async function select(input: {
    identity: UserIdentity;
    models: AvailableModelInfo[];
    currentModel?: ModelPreference;
  }): Promise<MemoryModelSelectionResult> {
    const requestId = createFeishuChoiceRequestId();
    const options: FeishuChoiceOption[] = input.models.map((model) => ({
      label: model.label,
      value: `${model.provider}/${model.id}`,
    }));
    const currentLabel = input.currentModel
      ? `${input.currentModel.provider}/${input.currentModel.id}`
      : "未配置";
    const content = buildFeishuChoiceSelectCardContent({
      requestId,
      title: "配置记忆模型",
      question: `当前记忆模型：${currentLabel}\n请选择用于 /new 自动提炼记忆的模型。`,
      placeholder: "选择记忆模型",
      options,
    });
    const messageId = await messenger.sendFeishuMessage(input.identity.openId, "interactive", content);
    if (!messageId) {
      throw new Error("MEMORY_MODEL_SELECTOR_SEND_FAILED");
    }

    const result = await choiceStore.waitForChoice({
      requestId,
      openId: input.identity.openId,
      options,
      timeoutMs: MODEL_SELECTION_TIMEOUT_MS,
    });
    if (result.status === "answered" && result.selected) {
      return { status: "answered", selected: result.selected };
    }
    return { status: result.status === "answered" ? "aborted" : result.status };
  }

  return { select };
}
