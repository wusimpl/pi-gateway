import { randomUUID } from "node:crypto";

export const FEISHU_CHOICE_INTERACTION_TYPE = "pi.ask_user_choice";
export const FEISHU_CHOICE_CANCEL_VALUE = "__cancel__";

export interface FeishuChoiceOption {
  label: string;
  value: string;
  description?: string;
}

export interface FeishuChoiceCardInput {
  requestId: string;
  title: string;
  question: string;
  options: FeishuChoiceOption[];
}

export interface FeishuChoiceCardAction {
  requestId: string;
  openId: string;
  optionValue?: string;
  optionValues?: string[];
  optionLabel?: string;
}

export interface FeishuChoiceCardActionResponse {
  toast: {
    type: "success" | "warning" | "error";
    content: string;
  };
}

export function createFeishuChoiceRequestId(): string {
  return randomUUID();
}

export function buildFeishuChoiceCardContent(input: FeishuChoiceCardInput): Record<string, unknown> {
  const options = input.options.map((option, index) => ({
    tag: "button",
    text: {
      tag: "plain_text",
      content: option.label,
    },
    type: index === 0 ? "primary" : "default",
    value: buildButtonValue(input.requestId, option),
  }));

  return {
    config: {
      wide_screen_mode: true,
      enable_forward: false,
    },
    header: {
      title: {
        tag: "plain_text",
        content: input.title,
      },
      template: "blue",
    },
    elements: [
      {
        tag: "markdown",
        content: buildQuestionMarkdown(input.question, input.options),
      },
      {
        tag: "action",
        layout: "flow",
        actions: [
          ...options,
          {
            tag: "button",
            text: {
              tag: "plain_text",
              content: "取消",
            },
            type: "default",
            value: buildButtonValue(input.requestId, {
              label: "取消",
              value: FEISHU_CHOICE_CANCEL_VALUE,
            }),
          },
        ],
      },
    ],
  };
}

export function buildFeishuChoiceSelectCardContent(
  input: FeishuChoiceCardInput & { placeholder?: string },
): Record<string, unknown> {
  return {
    schema: "2.0",
    config: {
      wide_screen_mode: true,
      enable_forward: false,
    },
    header: {
      title: {
        tag: "plain_text",
        content: input.title,
      },
      template: "blue",
    },
    body: {
      direction: "vertical",
      elements: [
        {
          tag: "markdown",
          content: input.question,
        },
        {
          tag: "select_static",
          placeholder: {
            tag: "plain_text",
            content: input.placeholder?.trim() || "请选择",
          },
          options: input.options.map((option) => ({
            text: {
              tag: "plain_text",
              content: option.label,
            },
            value: option.value,
          })),
          type: "default",
          width: "fill",
          behaviors: [
            {
              type: "callback",
              value: buildInteractionValue(input.requestId),
            },
          ],
        },
      ],
    },
  };
}

export function buildFeishuChoiceMultiSelectCardContent(
  input: FeishuChoiceCardInput & {
    placeholder?: string;
    selectedValues?: string[];
  },
): Record<string, unknown> {
  const fieldName = "selected_options";
  return {
    schema: "2.0",
    config: {
      wide_screen_mode: true,
      enable_forward: false,
    },
    header: {
      title: {
        tag: "plain_text",
        content: input.title,
      },
      template: "blue",
    },
    body: {
      direction: "vertical",
      elements: [
        {
          tag: "markdown",
          content: input.question,
        },
        {
          tag: "form",
          name: "choice_form",
          elements: [
            {
              tag: "multi_select_static",
              name: fieldName,
              required: true,
              placeholder: {
                tag: "plain_text",
                content: input.placeholder?.trim() || "请选择",
              },
              selected_values: input.selectedValues ?? [],
              options: input.options.map((option) => ({
                text: {
                  tag: "plain_text",
                  content: option.label,
                },
                value: option.value,
              })),
              type: "default",
              width: "fill",
            },
            {
              tag: "button",
              text: {
                tag: "plain_text",
                content: "提交",
              },
              type: "primary",
              width: "default",
              form_action_type: "submit",
              name: "choice_submit",
              behaviors: [
                {
                  type: "callback",
                  value: buildInteractionValue(input.requestId),
                },
              ],
            },
          ],
        },
      ],
    },
  };
}

export function parseFeishuChoiceCardAction(data: Record<string, unknown>): FeishuChoiceCardAction | null {
  const payload = asRecord(data.event) ?? data;
  const action = asRecord(payload.action);
  const value = asRecord(action?.value);
  if (!action || !value) return null;

  const interactionType = asString(value.interaction_type ?? value.interactionType);
  if (interactionType !== FEISHU_CHOICE_INTERACTION_TYPE) return null;

  const requestId = asString(value.request_id ?? value.requestId);
  const optionValue = asOptionalString(value.option_value ?? value.optionValue ?? action.option);
  const optionValues = extractOptionValues(action);
  const openId = extractOpenId(payload);
  if (!requestId || (!optionValue && optionValues.length === 0) || !openId) return null;

  return {
    requestId,
    openId,
    ...(optionValue ? { optionValue } : {}),
    ...(optionValues.length > 0 ? { optionValues } : {}),
    optionLabel: asOptionalString(value.option_label ?? value.optionLabel),
  };
}

export function buildFeishuChoiceActionToast(
  type: FeishuChoiceCardActionResponse["toast"]["type"],
  content: string,
): FeishuChoiceCardActionResponse {
  return {
    toast: {
      type,
      content,
    },
  };
}

function buildButtonValue(requestId: string, option: FeishuChoiceOption): Record<string, string> {
  return {
    ...buildInteractionValue(requestId),
    option_value: option.value,
    option_label: option.label,
  };
}

function buildInteractionValue(requestId: string): Record<string, string> {
  return {
    interaction_type: FEISHU_CHOICE_INTERACTION_TYPE,
    request_id: requestId,
  };
}

function buildQuestionMarkdown(question: string, options: FeishuChoiceOption[]): string {
  const lines = [`**${escapeMarkdown(question)}**`];
  const descriptions = options
    .filter((option) => option.description?.trim())
    .map((option) => `- **${escapeMarkdown(option.label)}**：${escapeMarkdown(option.description!.trim())}`);
  if (descriptions.length > 0) {
    lines.push("", ...descriptions);
  }
  return lines.join("\n");
}

function escapeMarkdown(text: string): string {
  return text.replace(/[\\`*_{}\[\]()#+\-.!|>]/g, "\\$&");
}

function extractOptionValues(action: Record<string, unknown>): string[] {
  const formValue = asRecord(action.form_value ?? action.formValue);
  const selected = formValue?.selected_options;
  if (!Array.isArray(selected)) {
    return [];
  }
  return selected.filter((value): value is string => typeof value === "string" && value.length > 0);
}

function extractOpenId(payload: Record<string, unknown>): string {
  const operator = asRecord(payload.operator);
  const user = asRecord(payload.user);
  return asString(
    payload.open_id
      ?? payload.openId
      ?? operator?.open_id
      ?? operator?.openId
      ?? user?.open_id
      ?? user?.openId,
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asOptionalString(value: unknown): string | undefined {
  const text = asString(value).trim();
  return text || undefined;
}
