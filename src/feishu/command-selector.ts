import type { ConversationTarget } from "../conversation.js";
import type { UserIdentity } from "../types.js";
import {
  buildFeishuChoiceMultiSelectCardContent,
  buildFeishuChoiceSelectCardContent,
  createFeishuChoiceRequestId,
  type FeishuChoiceOption,
} from "./choice-card.js";
import type { FeishuChoiceInteractionStore } from "./choice-interactions.js";
import type { FeishuMessenger } from "./send.js";

const COMMAND_SELECTION_TIMEOUT_MS = 5 * 60 * 1000;

export type CommandSelectionResult =
  | { status: "answered"; selected?: string; selectedValues?: string[] }
  | { status: "cancelled" | "timeout" | "aborted" };

export interface FeishuCommandSelector {
  select(input: {
    identity: UserIdentity;
    conversationTarget?: ConversationTarget;
    commandName: string;
    permissionArgs?: string;
    title: string;
    question: string;
    placeholder?: string;
    options: FeishuChoiceOption[];
    multiple?: boolean;
    selectedValues?: string[];
  }): Promise<CommandSelectionResult>;
}

export function createFeishuCommandSelector(
  messenger: Pick<FeishuMessenger, "sendFeishuMessage" | "sendFeishuMessageToTarget">,
  choiceStore: Pick<FeishuChoiceInteractionStore, "waitForChoice">,
): FeishuCommandSelector {
  async function select(input: Parameters<FeishuCommandSelector["select"]>[0]): Promise<CommandSelectionResult> {
    const requestId = createFeishuChoiceRequestId();
    const content = input.multiple
      ? buildFeishuChoiceMultiSelectCardContent({
          requestId,
          title: input.title,
          question: input.question,
          placeholder: input.placeholder,
          options: input.options,
          selectedValues: input.selectedValues,
        })
      : buildFeishuChoiceSelectCardContent({
          requestId,
          title: input.title,
          question: input.question,
          placeholder: input.placeholder,
          options: input.options,
        });
    const messageId = input.conversationTarget && input.conversationTarget.kind !== "p2p"
      ? await messenger.sendFeishuMessageToTarget(input.conversationTarget, "interactive", content)
      : await messenger.sendFeishuMessage(input.identity.openId, "interactive", content);
    if (!messageId) {
      throw new Error("COMMAND_SELECTOR_SEND_FAILED");
    }

    const result = await choiceStore.waitForChoice({
      requestId,
      openId: input.identity.openId,
      options: input.options,
      timeoutMs: COMMAND_SELECTION_TIMEOUT_MS,
    });
    if (result.status !== "answered") {
      return { status: result.status };
    }
    return {
      status: "answered",
      selected: result.selected,
      selectedValues: result.selected_values,
    };
  }

  return { select };
}
