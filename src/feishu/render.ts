import { marked } from "marked";
import type { Token, Tokens } from "marked";
import { chunkText } from "./text.js";

export interface RenderedFeishuMessage {
  msgType: "text" | "interactive";
  content: Record<string, unknown>;
}

export interface FeishuToolCallsPanel {
  /** 折叠面板标题 */
  title: string;
  /** 展开后的 Markdown 明细 */
  content: string;
  /** 卡片发送失败或超长回退纯文本时附加的内容 */
  fallbackText?: string;
}

export interface RenderAssistantMessageOptions {
  toolCallsPanel?: FeishuToolCallsPanel;
}

type CardElement = MarkdownCardElement | TableCardElement | CollapsiblePanelCardElement;

interface MarkdownCardElement {
  tag: "markdown";
  content: string;
  text_align: "left";
  text_size?: "normal" | "notation";
}

interface CollapsiblePanelCardElement {
  tag: "collapsible_panel";
  expanded: boolean;
  margin: string;
  padding: string;
  vertical_spacing: string;
  border: {
    color: string;
    corner_radius: string;
  };
  header: {
    title: {
      tag: "markdown";
      content: string;
    };
    vertical_align: "center";
    padding: string;
    icon: {
      tag: "standard_icon";
      token: string;
      color: string;
      size: string;
    };
    icon_position: "right";
    icon_expanded_angle: number;
  };
  elements: MarkdownCardElement[];
}

interface TableCardElement {
  tag: "table";
  page_size: number;
  row_height: "middle";
  header_style: {
    bold: true;
    text_align: "left";
    background_style: "grey";
  };
  columns: TableColumn[];
  rows: Array<Record<string, string | number>>;
}

interface TableColumn {
  name: string;
  display_name: string;
  data_type: "text" | "number";
}

const MAX_CARD_ELEMENTS = 30;
const MAX_CARD_CONTENT_CHARS = 12000;

export function buildToolCallsCollapsiblePanel(
  panel: FeishuToolCallsPanel,
): CollapsiblePanelCardElement {
  return {
    tag: "collapsible_panel",
    expanded: false,
    margin: "8px 0px 0px 0px",
    padding: "8px 8px 8px 8px",
    vertical_spacing: "8px",
    border: {
      color: "grey",
      corner_radius: "5px",
    },
    header: {
      title: {
        tag: "markdown",
        content: `<font color='grey'>${panel.title}</font>`,
      },
      vertical_align: "center",
      padding: "4px 8px 4px 8px",
      icon: {
        tag: "standard_icon",
        token: "down-small-ccm_outlined",
        color: "grey",
        size: "16px 16px",
      },
      icon_position: "right",
      icon_expanded_angle: -180,
    },
    elements: [
      {
        tag: "markdown",
        content: panel.content,
        text_align: "left",
        text_size: "notation",
      },
    ],
  };
}

export function renderAssistantMessage(
  text: string,
  textChunkLimit: number,
  options?: RenderAssistantMessageOptions,
): RenderedFeishuMessage[] {
  const normalized = text.replace(/\r\n/g, "\n").trimEnd();
  const toolCallsPanel = options?.toolCallsPanel;
  if (!normalized && !toolCallsPanel) return [];

  const tokens = normalized ? marked.lexer(normalized, { gfm: true }) : ([] as unknown as TokensList);
  if (!toolCallsPanel && !shouldRenderAsCard(tokens)) {
    return chunkText(normalized, textChunkLimit).map((chunk) => ({
      msgType: "text",
      content: { text: chunk },
    }));
  }

  const elements = normalized ? buildCardElements(tokens) : [];
  if (normalized && elements.length === 0) {
    elements.push({
      tag: "markdown",
      content: normalized,
      text_align: "left",
    });
  }
  if (toolCallsPanel) {
    elements.push(buildToolCallsCollapsiblePanel(toolCallsPanel));
  }

  if (elements.length === 0 || elements.some((element) => estimateElementSize(element) > MAX_CARD_CONTENT_CHARS)) {
    const fallbackText = [
      normalized,
      toolCallsPanel ? (toolCallsPanel.fallbackText ?? `${toolCallsPanel.title}\n${toolCallsPanel.content}`) : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    return chunkText(fallbackText, textChunkLimit).map((chunk) => ({
      msgType: "text",
      content: { text: chunk },
    }));
  }

  return chunkCardElements(elements).map((chunk) => ({
    msgType: "interactive",
    content: {
      schema: "2.0",
      body: {
        direction: "vertical",
        padding: "12px 12px 12px 12px",
        elements: chunk,
      },
    },
  }));
}

function shouldRenderAsCard(tokens: TokensList): boolean {
  return tokens.some((token) => {
    switch (token.type) {
      case "table":
      case "list":
      case "heading":
      case "code":
      case "blockquote":
      case "hr":
        return true;
      case "paragraph":
      case "text":
        return hasRichInlineSyntax(token.tokens);
      case "html":
        return true;
      default:
        return false;
    }
  });
}

function buildCardElements(tokens: TokensList): CardElement[] {
  const elements: CardElement[] = [];
  const markdownParts: string[] = [];

  const flushMarkdown = () => {
    const content = normalizeMarkdownForCard(markdownParts.join(""));
    if (!content) {
      markdownParts.length = 0;
      return;
    }
    elements.push({
      tag: "markdown",
      content,
      text_align: "left",
    });
    markdownParts.length = 0;
  };

  for (const token of tokens) {
    if (token.type === "space") {
      markdownParts.push(token.raw);
      continue;
    }

    if (isTableToken(token)) {
      flushMarkdown();
      elements.push(buildTableElement(token));
      continue;
    }

    markdownParts.push(blockTokenToMarkdown(token));
  }

  flushMarkdown();
  return elements;
}

function blockTokenToMarkdown(token: Token): string {
  if (token.type === "heading") {
    return `**${extractInlineText(token.tokens) || token.text}**`;
  }
  if ("raw" in token && typeof token.raw === "string") {
    return token.raw;
  }
  return "";
}

function buildTableElement(token: Tokens.Table): TableCardElement {
  const columns: TableColumn[] = token.header.map((cell, index) => {
    const name = `col_${index}`;
    const values = token.rows.map((row) => inlineCellText(row[index]));
    const isNumberColumn = values.length > 0 && values.every(isNumericCell);

    return {
      name,
      display_name: inlineCellText(cell) || `Column ${index + 1}`,
      data_type: isNumberColumn ? "number" : "text",
    };
  });

  const rows = token.rows.map((row) => {
    const result: Record<string, string | number> = {};
    for (let index = 0; index < columns.length; index++) {
      const value = inlineCellText(row[index]);
      result[columns[index].name] =
        columns[index].data_type === "number" ? Number(value.replace(/,/g, "")) : value;
    }
    return result;
  });

  return {
    tag: "table",
    page_size: Math.min(Math.max(rows.length, 1), 10),
    row_height: "middle",
    header_style: {
      bold: true,
      text_align: "left",
      background_style: "grey",
    },
    columns,
    rows,
  };
}

function isTableToken(token: Token): token is Tokens.Table {
  return token.type === "table";
}

function normalizeMarkdownForCard(content: string): string {
  return content
    .trim()
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_match, alt: string, url: string) => {
      const label = alt.trim() ? `图片: ${alt.trim()}` : "图片链接";
      return `[${label}](${url.trim()})`;
    });
}

function hasRichInlineSyntax(tokens: Token[] | undefined): boolean {
  if (!tokens || tokens.length === 0) return false;
  return tokens.some((token) => {
    switch (token.type) {
      case "strong":
      case "em":
      case "del":
      case "link":
      case "image":
      case "codespan":
      case "br":
        return true;
      case "text":
        return hasRichInlineSyntax(token.tokens);
      default:
        return "tokens" in token ? hasRichInlineSyntax(token.tokens as Token[]) : false;
    }
  });
}

function extractInlineText(tokens: Token[] | undefined): string {
  if (!tokens || tokens.length === 0) return "";

  return tokens
    .map((token) => {
      switch (token.type) {
        case "text":
          return token.text;
        case "strong":
        case "em":
        case "del":
          return extractInlineText(token.tokens);
        case "codespan":
          return token.text;
        case "link": {
          const text = extractInlineText(token.tokens) || token.text || "";
          return token.href ? `${text} (${token.href})` : text;
        }
        case "image":
          return token.text || token.href || "";
        case "br":
          return " ";
        default:
          if ("tokens" in token) {
            return extractInlineText(token.tokens as Token[]);
          }
          return "text" in token && typeof token.text === "string" ? token.text : "";
      }
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

function inlineCellText(cell: Tokens.TableCell | undefined): string {
  if (!cell) return "";
  return extractInlineText(cell.tokens) || cell.text || "";
}

function isNumericCell(value: string): boolean {
  return /^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value.trim());
}

function chunkCardElements(elements: CardElement[]): CardElement[][] {
  const chunks: CardElement[][] = [];
  let current: CardElement[] = [];
  let currentSize = 0;

  for (const element of elements) {
    const nextSize = estimateElementSize(element);
    const wouldOverflow =
      current.length >= MAX_CARD_ELEMENTS || currentSize + nextSize > MAX_CARD_CONTENT_CHARS;

    if (wouldOverflow && current.length > 0) {
      chunks.push(current);
      current = [];
      currentSize = 0;
    }

    current.push(element);
    currentSize += nextSize;
  }

  if (current.length > 0) {
    chunks.push(current);
  }

  return chunks;
}

function estimateElementSize(element: CardElement): number {
  return JSON.stringify(element).length;
}

type TokensList = ReturnType<typeof marked.lexer>;
