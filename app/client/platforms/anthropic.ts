import { Anthropic, ApiPath } from "@/app/constant";
import {
  ChatOptions,
  getHeaders,
  LLMApi,
  RequestMessage,
  SpeechOptions,
} from "../api";
import {
  useAccessStore,
  useAppConfig,
  useChatStore,
  usePluginStore,
  ChatMessageTool,
} from "@/app/store";
import { getClientConfig } from "@/app/config/client";
import { ANTHROPIC_BASE_URL } from "@/app/constant";
import { getMessageTextContent, isVisionModel } from "@/app/utils";
import {
  detectAnthropicStreamTermination,
  preProcessImageContent,
  streamWithThink,
} from "@/app/utils/chat";
import { cloudflareAIGatewayUrl } from "@/app/utils/cloudflare";
import {
  createAnthropicStreamUsageExtractor,
  fromAnthropicUsage,
} from "@/app/utils/token-usage";
import type { AnthropicPromptCacheMode } from "@/app/utils/prompt-cache";
import { RequestPayload } from "./openai";
import { fetch } from "@/app/utils/stream";

export type AnthropicCacheControl = {
  type: "ephemeral";
  ttl?: "1h";
};

export type MultiBlockContent = {
  type: "image" | "text";
  source?: {
    type: string;
    media_type: string;
    data: string;
  };
  text?: string;
  cache_control?: AnthropicCacheControl;
};

export type AnthropicSystemBlock = {
  type: "text";
  text: string;
  cache_control?: AnthropicCacheControl;
};

export type AnthropicTool = {
  name: string;
  description?: string;
  input_schema?: unknown;
  cache_control?: AnthropicCacheControl;
};

export type AnthropicMessage = {
  role: (typeof ClaudeMapper)[keyof typeof ClaudeMapper];
  content: string | MultiBlockContent[];
};

type AnthropicStreamContentBlock = {
  type: "thinking" | "redacted_thinking" | "text" | "tool_use";
  id?: string;
  name?: string;
  thinking?: string;
  signature?: string;
  text?: string;
  input?: unknown;
  data?: string;
  [key: string]: unknown;
};

type AnthropicStreamDelta = {
  type:
    | "text_delta"
    | "input_json_delta"
    | "thinking_delta"
    | "signature_delta";
  text?: string;
  thinking?: string;
  partial_json?: string;
  signature?: string;
};

export function createAnthropicResponseContentAccumulator() {
  const blocks = new Map<number, AnthropicStreamContentBlock>();
  const toolInputs = new Map<number, string>();

  return {
    start(index: number, contentBlock: AnthropicStreamContentBlock) {
      blocks.set(index, { ...contentBlock });
    },
    appendDelta(index: number, delta: AnthropicStreamDelta) {
      const contentBlock = blocks.get(index);
      if (!contentBlock) {
        return;
      }

      if (
        delta.type === "thinking_delta" &&
        typeof delta.thinking === "string"
      ) {
        contentBlock.thinking = `${contentBlock.thinking ?? ""}${
          delta.thinking
        }`;
      }

      if (
        delta.type === "signature_delta" &&
        typeof delta.signature === "string"
      ) {
        contentBlock.signature = `${contentBlock.signature ?? ""}${
          delta.signature
        }`;
      }

      if (delta.type === "text_delta" && typeof delta.text === "string") {
        contentBlock.text = `${contentBlock.text ?? ""}${delta.text}`;
      }

      if (
        delta.type === "input_json_delta" &&
        typeof delta.partial_json === "string"
      ) {
        toolInputs.set(
          index,
          `${toolInputs.get(index) ?? ""}${delta.partial_json}`,
        );
      }
    },
    stop(index: number) {
      const contentBlock = blocks.get(index);
      const inputJson = toolInputs.get(index);

      if (contentBlock?.type !== "tool_use" || inputJson === undefined) {
        return;
      }

      try {
        contentBlock.input = JSON.parse(inputJson);
      } catch {
        return;
      }
    },
    take() {
      const content = [...blocks.entries()]
        .sort(([leftIndex], [rightIndex]) => leftIndex - rightIndex)
        .map(([, contentBlock]) => contentBlock);

      blocks.clear();
      toolInputs.clear();

      return content;
    },
  };
}

type AnthropicThinkingDisplay = "summarized" | "omitted";

type AnthropicAdaptiveThinking = {
  type: "adaptive";
  display?: AnthropicThinkingDisplay;
};

type AnthropicEnabledThinking = {
  type: "enabled";
  budget_tokens: number;
  display?: AnthropicThinkingDisplay;
};

type AnthropicDisabledThinking = {
  type: "disabled";
};

// Claude Sonnet 5.5 only: turns off up-front thinking. It takes no other
// field, and the API rejects it at xhigh/max effort.
type AnthropicBetweenToolsThinking = {
  type: "between_tools";
};

type AnthropicThinkingConfig =
  | AnthropicAdaptiveThinking
  | AnthropicEnabledThinking
  | AnthropicDisabledThinking
  | AnthropicBetweenToolsThinking;

type AnthropicOutputEffort = "low" | "medium" | "high" | "xhigh" | "max";

type AnthropicReasoningEffort =
  | "auto"
  | "none"
  | "minimal"
  | AnthropicOutputEffort;

export interface AnthropicChatRequest {
  model: string; // The model that will complete your prompt.
  system?: AnthropicSystemBlock[]; // System prompts; Anthropic has no system role in messages.
  messages: AnthropicMessage[]; // The prompt that you want Claude to complete.
  tools?: AnthropicTool[];
  max_tokens: number; // The maximum number of tokens to generate before stopping.
  stop_sequences?: string[]; // Sequences that will cause the model to stop generating completion text.
  temperature?: number; // Amount of randomness injected into the response.
  top_p?: number; // Use nucleus sampling.
  top_k?: number; // Only sample from the top K options for each subsequent token.
  metadata?: object; // An object describing metadata about the request.
  stream?: boolean; // Whether to incrementally stream the response using server-sent events.
  thinking?: AnthropicThinkingConfig;
  output_config?: {
    effort?: AnthropicOutputEffort;
  };
}

export interface ChatRequest {
  model: string; // The model that will complete your prompt.
  prompt: string; // The prompt that you want Claude to complete.
  max_tokens_to_sample: number; // The maximum number of tokens to generate before stopping.
  stop_sequences?: string[]; // Sequences that will cause the model to stop generating completion text.
  temperature?: number; // Amount of randomness injected into the response.
  top_p?: number; // Use nucleus sampling.
  top_k?: number; // Only sample from the top K options for each subsequent token.
  metadata?: object; // An object describing metadata about the request.
  stream?: boolean; // Whether to incrementally stream the response using server-sent events.
}

export interface ChatResponse {
  completion: string;
  stop_reason: "stop_sequence" | "max_tokens";
  model: string;
}

export type ChatStreamResponse = ChatResponse & {
  stop?: string;
  log_id: string;
};

const ClaudeMapper = {
  assistant: "assistant",
  user: "user",
} as const;

const keys = ["claude-2, claude-instant-1"];
const ANTHROPIC_MIN_THINKING_BUDGET = 1024;
const ANTHROPIC_ALWAYS_ON_THINKING_MODELS = new Set([
  "claude-fable-5-2",
  "claude-fable-5-1",
  "claude-fable-5",
  "claude-opus-5-5",
]);
const ANTHROPIC_ADAPTIVE_THINKING_MODELS = new Set([
  "claude-fable-5-2",
  "claude-fable-5-1",
  "claude-fable-5",
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-sonnet-5",
  "claude-haiku-5-5",
  "claude-opus-4-8",
  "claude-opus-4-7",
  "claude-opus-4-6",
  "claude-sonnet-4-6",
]);
const ANTHROPIC_XHIGH_EFFORT_MODELS = new Set([
  "claude-fable-5-2",
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-sonnet-5",
  "claude-haiku-5-5",
  "claude-fable-5-1",
  "claude-fable-5",
  "claude-opus-4-8",
  "claude-opus-4-7",
]);
const ANTHROPIC_DEFAULT_SAMPLING_MODELS = new Set([
  "claude-fable-5-2",
  "claude-fable-5-1",
  "claude-fable-5",
  "claude-mythos-5-2",
  "claude-mythos-5-1",
  "claude-mythos-5",
  "claude-mythos-preview",
  "claude-opus-5",
  "claude-opus-5-5",
  "claude-opus-4-8",
  "claude-opus-4-7",
  "claude-sonnet-5-5",
  "claude-sonnet-5",
  "claude-haiku-5-5",
]);
// Models whose API default effort is "medium" rather than "high".
const ANTHROPIC_MEDIUM_DEFAULT_EFFORT_MODELS = new Set([
  "claude-opus-5-5",
  "claude-haiku-5-5",
]);
// Thinking is on when the field is omitted, so "none" has to be sent
// explicitly. Sonnet 5.5 rejects "disabled" and uses "between_tools" instead.
const ANTHROPIC_EXPLICIT_DISABLED_THINKING_MODELS = new Set([
  "claude-sonnet-5",
  "claude-haiku-5-5",
]);
const ANTHROPIC_BETWEEN_TOOLS_THINKING_MODELS = new Set(["claude-sonnet-5-5"]);
const ANTHROPIC_MAX_OUTPUT_TOKENS = new Map([
  ["claude-fable-5-2", 128000],
  ["claude-fable-5-1", 128000],
  ["claude-fable-5", 128000],
  ["claude-opus-5-5", 128000],
  ["claude-sonnet-5-5", 128000],
  ["claude-sonnet-5", 128000],
  ["claude-haiku-5-5", 128000],
  ["claude-haiku-4-5", 64000],
  ["claude-haiku-4-5-20251001", 64000],
]);

function normalizeAnthropicModel(model: string) {
  return model.trim().toLowerCase();
}

function supportsAnthropicAdaptiveThinking(model: string) {
  const normalizedModel = normalizeAnthropicModel(model);

  return ANTHROPIC_ADAPTIVE_THINKING_MODELS.has(normalizedModel);
}

function hasAnthropicAlwaysOnThinking(model: string) {
  const normalizedModel = normalizeAnthropicModel(model);

  return ANTHROPIC_ALWAYS_ON_THINKING_MODELS.has(normalizedModel);
}

function supportsAnthropicThinking(model: string) {
  const normalizedModel = normalizeAnthropicModel(model);

  if (supportsAnthropicAdaptiveThinking(normalizedModel)) {
    return true;
  }

  return (
    /^claude-fable-5(?:-|$)/.test(normalizedModel) ||
    /^claude-3-7-sonnet-20250219(?:-thinking)?$/.test(normalizedModel) ||
    /^claude-(?:opus|sonnet)-4(?:-|$)/.test(normalizedModel) ||
    /^claude-haiku-4-5(?:-|$)/.test(normalizedModel)
  );
}

function resolveAnthropicAdaptiveEffort(
  model: string,
  reasoningEffort: Exclude<AnthropicReasoningEffort, "none">,
): AnthropicOutputEffort {
  const normalizedModel = normalizeAnthropicModel(model);

  if (reasoningEffort === "auto") {
    return ANTHROPIC_MEDIUM_DEFAULT_EFFORT_MODELS.has(normalizedModel)
      ? "medium"
      : "high";
  }

  if (reasoningEffort === "minimal") {
    return "low";
  }

  if (
    reasoningEffort === "xhigh" &&
    !ANTHROPIC_XHIGH_EFFORT_MODELS.has(normalizedModel)
  ) {
    console.warn(
      `[Anthropic] Effort 'xhigh' is not supported on ${model}, falling back to 'high'`,
    );
    return "high";
  }

  return reasoningEffort;
}

function resolveAnthropicManualThinkingBudget(
  maxTokens: number,
  reasoningEffort: AnthropicReasoningEffort,
) {
  if (maxTokens <= ANTHROPIC_MIN_THINKING_BUDGET) {
    console.warn(
      `[Anthropic] max_tokens=${maxTokens} is too small for manual thinking; skipping thinking configuration`,
    );
    return undefined;
  }

  const budgetRatioByEffort: Record<AnthropicReasoningEffort, number> = {
    auto: 0.5,
    none: 0,
    minimal: 0.25,
    low: 0.25,
    medium: 0.5,
    high: 0.75,
    xhigh: 0.9,
    max: 0.95,
  };

  const budgetTokens = Math.floor(
    maxTokens * budgetRatioByEffort[reasoningEffort],
  );

  return Math.min(
    Math.max(budgetTokens, ANTHROPIC_MIN_THINKING_BUDGET),
    maxTokens - 1,
  );
}

export function buildAnthropicThinkingConfig(
  model: string,
  maxTokens: number,
  reasoningEffort: AnthropicReasoningEffort,
): Pick<AnthropicChatRequest, "thinking" | "output_config"> {
  const effectiveReasoningEffort =
    reasoningEffort === "none" && hasAnthropicAlwaysOnThinking(model)
      ? "auto"
      : reasoningEffort;

  if (effectiveReasoningEffort === "none") {
    const normalizedModel = normalizeAnthropicModel(model);

    if (ANTHROPIC_BETWEEN_TOOLS_THINKING_MODELS.has(normalizedModel)) {
      return { thinking: { type: "between_tools" } };
    }

    if (ANTHROPIC_EXPLICIT_DISABLED_THINKING_MODELS.has(normalizedModel)) {
      return { thinking: { type: "disabled" } };
    }
  }

  if (
    effectiveReasoningEffort === "none" ||
    !supportsAnthropicThinking(model)
  ) {
    return {};
  }

  if (supportsAnthropicAdaptiveThinking(model)) {
    return {
      thinking: {
        type: "adaptive",
        display: "summarized",
      },
      output_config: {
        effort: resolveAnthropicAdaptiveEffort(model, effectiveReasoningEffort),
      },
    };
  }

  const budgetTokens = resolveAnthropicManualThinkingBudget(
    maxTokens,
    effectiveReasoningEffort,
  );

  if (!budgetTokens) {
    return {};
  }

  return {
    thinking: {
      type: "enabled",
      budget_tokens: budgetTokens,
      display: "summarized",
    },
  };
}

export function buildAnthropicSamplingConfig(
  model: string,
  temperature?: number,
): Pick<AnthropicChatRequest, "temperature"> {
  const normalizedModel = normalizeAnthropicModel(model);

  if (ANTHROPIC_DEFAULT_SAMPLING_MODELS.has(normalizedModel)) {
    return {};
  }

  return temperature === undefined ? {} : { temperature };
}

export function resolveAnthropicMaxTokens(model: string, maxTokens: number) {
  const modelMaxTokens = ANTHROPIC_MAX_OUTPUT_TOKENS.get(
    normalizeAnthropicModel(model),
  );

  return modelMaxTokens === undefined
    ? maxTokens
    : Math.min(maxTokens, modelMaxTokens);
}

export type AnthropicInputMessage = Omit<RequestMessage, "role"> & {
  role: keyof typeof ClaudeMapper;
};

// Anthropic takes system prompts as a top-level `system` field, so pull them
// out of the conversation (in order) instead of sending them as user turns.
export function splitAnthropicSystem(messages: RequestMessage[]): {
  system: AnthropicSystemBlock[];
  messages: AnthropicInputMessage[];
} {
  const system: AnthropicSystemBlock[] = [];
  const rest: AnthropicInputMessage[] = [];

  for (const message of messages) {
    if (message.role === "system") {
      const text = getMessageTextContent(message);
      if (text.trim()) system.push({ type: "text", text });
    } else {
      rest.push({ role: message.role, content: message.content });
    }
  }

  return { system, messages: rest };
}

export function buildAnthropicMessages(
  messages: AnthropicInputMessage[],
  visionModel: boolean,
): AnthropicMessage[] {
  // roles must alternate between "user" and "assistant" in claude, so add a fake assistant message between two user messages
  const alternating: AnthropicInputMessage[] = [];
  messages.forEach((message, i) => {
    alternating.push(message);
    if (message.role === "user" && messages[i + 1]?.role === "user") {
      alternating.push({ role: "assistant", content: ";" });
    }
  });

  const prompt: AnthropicMessage[] = alternating
    .filter((v) => {
      if (!v.content) return false;
      if (typeof v.content === "string" && !v.content.trim()) return false;
      return true;
    })
    .map((v) => {
      const { role, content } = v;
      const insideRole = ClaudeMapper[role];

      if (!visionModel || typeof content === "string") {
        return {
          role: insideRole,
          content: getMessageTextContent(v),
        };
      }
      return {
        role: insideRole,
        content: content
          .filter((v) => v.image_url || v.text)
          .map(({ type, text, image_url }) => {
            if (type === "text") {
              return {
                type,
                text: text!,
              };
            }
            const { url = "" } = image_url || {};
            const colonIndex = url.indexOf(":");
            const semicolonIndex = url.indexOf(";");
            const comma = url.indexOf(",");

            const mimeType = url.slice(colonIndex + 1, semicolonIndex);
            const encodeType = url.slice(semicolonIndex + 1, comma);
            const data = url.slice(comma + 1);

            return {
              type: "image" as const,
              source: {
                type: encodeType,
                media_type: mimeType,
                data,
              },
            };
          }),
      };
    });

  if (prompt[0]?.role === "assistant") {
    prompt.unshift({
      role: "user",
      content: ";",
    });
  }

  // A trailing assistant turn would be sent as a prefill. That happens when the
  // request ended with a system message (e.g. the summarize instruction), which
  // now lives in the top-level system field.
  if (prompt[prompt.length - 1]?.role === "assistant") {
    prompt.push({
      role: "user",
      content: ";",
    });
  }

  return prompt;
}

// Anthropic rejects cache_control on thinking / redacted_thinking blocks.
const ANTHROPIC_CACHEABLE_BLOCK_TYPES = new Set([
  "text",
  "image",
  "document",
  "tool_use",
  "tool_result",
]);

export function resolveAnthropicPromptCacheMode(
  mode?: string,
): AnthropicPromptCacheMode {
  return mode === "off" || mode === "1h" ? mode : "5m";
}

function isAnthropicCacheableBlock(block: { type: string; text?: unknown }) {
  if (!ANTHROPIC_CACHEABLE_BLOCK_TYPES.has(block?.type)) return false;
  return (
    block.type !== "text" ||
    (typeof block.text === "string" && block.text.trim().length > 0)
  );
}

function anthropicCacheControl(
  mode: AnthropicPromptCacheMode,
): AnthropicCacheControl | undefined {
  if (mode === "off") return undefined;
  return mode === "1h"
    ? { type: "ephemeral", ttl: "1h" }
    : { type: "ephemeral" };
}

type AnthropicCacheable = { cache_control?: AnthropicCacheControl };

// Copy of item carrying exactly the given cache_control (none if omitted).
function withCacheControl<T extends AnthropicCacheable>(
  item: T,
  cacheControl?: AnthropicCacheControl,
): T {
  const copy: AnthropicCacheable = { ...item };
  delete copy.cache_control;
  if (cacheControl) copy.cache_control = { ...cacheControl };
  return copy as T;
}

function withCacheControlOnLast<T extends AnthropicCacheable>(
  items: T[],
  cacheControl?: AnthropicCacheControl,
): T[] {
  return items.map((item, index) =>
    withCacheControl(
      item,
      index === items.length - 1 ? cacheControl : undefined,
    ),
  );
}

function withCacheControlOnLastCacheableBlock(
  message: AnthropicMessage,
  cacheControl: AnthropicCacheControl,
): AnthropicMessage {
  const content: MultiBlockContent[] =
    typeof message.content === "string"
      ? [{ type: "text", text: message.content }]
      : message.content;

  for (let index = content.length - 1; index >= 0; index--) {
    if (isAnthropicCacheableBlock(content[index])) {
      const marked = content.slice();
      marked[index] = withCacheControl(content[index], cacheControl);
      return { ...message, content: marked };
    }
  }

  return message;
}

// Places prompt-cache breakpoints on the last tool, the last system block and
// the message before the final turn: at most 3 of Anthropic's 4 per request.
// The history breakpoint lets the next request read this one's prefix through
// the 20-block lookback. Existing markers are replaced, so re-applying after
// appending tool turns moves the history breakpoint forward. Returns a copy.
export function applyAnthropicCacheControl(
  body: AnthropicChatRequest,
  mode?: AnthropicPromptCacheMode,
): AnthropicChatRequest {
  const cacheControl = anthropicCacheControl(
    resolveAnthropicPromptCacheMode(mode),
  );

  const messages: AnthropicMessage[] = body.messages.map((message) =>
    typeof message.content === "string"
      ? { ...message }
      : {
          ...message,
          content: message.content.map((block) => withCacheControl(block)),
        },
  );

  const historyIndex = messages.length - 2;
  if (cacheControl && historyIndex >= 0) {
    messages[historyIndex] = withCacheControlOnLastCacheableBlock(
      messages[historyIndex],
      cacheControl,
    );
  }

  const result: AnthropicChatRequest = { ...body, messages };
  if (body.tools) {
    result.tools = withCacheControlOnLast(body.tools, cacheControl);
  }
  if (body.system) {
    result.system = withCacheControlOnLast(body.system, cacheControl);
  }
  return result;
}

export class ClaudeApi implements LLMApi {
  speech(options: SpeechOptions): Promise<ArrayBuffer> {
    throw new Error("Method not implemented.");
  }

  extractMessage(res: any) {
    console.log("[Response] claude response: ", res);

    return (
      res?.content?.find((block: any) => block?.type === "text")?.text ?? ""
    );
  }
  async chat(options: ChatOptions): Promise<void> {
    const visionModel = isVisionModel(options.config.model);

    const accessStore = useAccessStore.getState();

    const shouldStream = !!options.config.stream;

    const modelConfig = {
      ...useAppConfig.getState().modelConfig,
      ...useChatStore.getState().currentSession().mask.modelConfig,
      ...{
        model: options.config.model,
      },
    };

    // try get base64image from local cache image_url
    const messages: ChatOptions["messages"] = [];
    for (const v of options.messages) {
      const content = await preProcessImageContent(v.content);
      messages.push({ role: v.role, content });
    }

    const { system, messages: chatMessages } = splitAnthropicSystem(messages);
    const prompt = buildAnthropicMessages(chatMessages, visionModel);

    const maxTokens = resolveAnthropicMaxTokens(
      modelConfig.model,
      modelConfig.max_tokens,
    );
    const anthropicThinkingConfig = buildAnthropicThinkingConfig(
      modelConfig.model,
      maxTokens,
      (modelConfig.reasoningEffort ?? "auto") as AnthropicReasoningEffort,
    );
    const anthropicSamplingConfig = buildAnthropicSamplingConfig(
      modelConfig.model,
      modelConfig.temperature,
    );
    const promptCacheMode = resolveAnthropicPromptCacheMode(
      modelConfig.anthropicPromptCache,
    );

    const requestBody: AnthropicChatRequest = {
      ...(system.length > 0 ? { system } : {}),
      messages: prompt,
      stream: shouldStream,

      model: modelConfig.model,
      max_tokens: maxTokens,
      ...anthropicSamplingConfig,
      //top_p: modelConfig.top_p,
      // top_k: modelConfig.top_k,
      //top_k: 5,
      ...anthropicThinkingConfig,
    };

    const path = this.path(Anthropic.ChatPath);

    const controller = new AbortController();
    options.onController?.(controller);

    if (shouldStream) {
      let index = -1;
      const responseContent = createAnthropicResponseContentAccumulator();
      const [tools, funcs] = usePluginStore
        .getState()
        .getAsTools(
          useChatStore.getState().currentSession().mask?.plugin || [],
        );
      const anthropicTools: AnthropicTool[] = (tools as any[]).map((tool) => ({
        name: tool?.function?.name,
        description: tool?.function?.description,
        input_schema: tool?.function?.parameters,
      }));
      // Tools go into the body (not only streamWithThink's fallback) so the
      // last tool definition can carry a cache breakpoint.
      const streamRequestBody = applyAnthropicCacheControl(
        anthropicTools.length > 0
          ? { ...requestBody, tools: anthropicTools }
          : requestBody,
        promptCacheMode,
      );
      return streamWithThink(
        path,
        streamRequestBody,
        {
          ...getHeaders(),
          "anthropic-version": accessStore.anthropicApiVersion,
        },
        anthropicTools,
        funcs,
        controller,
        // parseSSE
        (text: string, runTools: ChatMessageTool[]) => {
          // console.log("parseSSE", text, runTools);
          let chunkJson:
            | undefined
            | {
                type:
                  | "message_start"
                  | "message_delta"
                  | "message_stop"
                  | "content_block_start"
                  | "content_block_delta"
                  | "content_block_stop";
                message?: {
                  id: string;
                  type: "message";
                  role: "assistant";
                  content: any[];
                  model: string;
                };
                content_block?: AnthropicStreamContentBlock;
                delta?: AnthropicStreamDelta;
                index?: number;
              };

          try {
            chunkJson = JSON.parse(text);
          } catch (e) {
            console.warn("[Anthropic] Failed to parse SSE chunk:", text);
            return { isThinking: false, content: undefined };
          }

          // Handle message-level events
          if (
            chunkJson?.type === "message_start" ||
            chunkJson?.type === "message_delta" ||
            chunkJson?.type === "message_stop"
          ) {
            console.log(`[Anthropic] ${chunkJson.type} event`);
            return { isThinking: false, content: undefined };
          }

          // Handle content block start events
          if (chunkJson?.type === "content_block_start") {
            if (
              typeof chunkJson.index === "number" &&
              chunkJson.content_block
            ) {
              responseContent.start(chunkJson.index, chunkJson.content_block);
            }

            if (chunkJson?.content_block?.type === "thinking") {
              console.log("[Thinking] Content block started");
              return {
                isThinking: true,
                content: chunkJson?.content_block?.thinking || "",
              };
            } else if (chunkJson?.content_block?.type === "text") {
              console.log("[Text] Content block started");
              return {
                isThinking: false,
                content: chunkJson?.content_block?.text || "",
              };
            } else if (chunkJson?.content_block?.type === "tool_use") {
              // Handle tool use start
              index += 1;
              const id = chunkJson?.content_block?.id || `tool_${index}`;
              const name = chunkJson?.content_block?.name;
              runTools.push({
                id,
                type: "function",
                function: {
                  name: name || "",
                  arguments: "",
                },
              });
              return { isThinking: false, content: undefined };
            }
            return { isThinking: false, content: undefined };
          }

          // Handle content block stop events
          if (chunkJson?.type === "content_block_stop") {
            if (typeof chunkJson.index === "number") {
              responseContent.stop(chunkJson.index);
            }

            console.log(
              "[Anthropic] Content block stopped, index:",
              chunkJson?.index,
            );
            return { isThinking: false, content: undefined };
          }

          // Handle content block delta events
          if (chunkJson?.type === "content_block_delta" && chunkJson?.delta) {
            const delta = chunkJson.delta;

            if (typeof chunkJson.index === "number") {
              responseContent.appendDelta(chunkJson.index, delta);
            }

            // Handle thinking delta
            if (delta.type === "thinking_delta" && delta.thinking) {
              console.log(
                "[Thinking] Delta received:",
                delta.thinking.substring(0, 50) + "...",
              );
              return { isThinking: true, content: delta.thinking };
            }

            // Handle text delta
            if (delta.type === "text_delta" && delta.text) {
              console.log(
                "[Text] Delta received:",
                delta.text.substring(0, 50) + "...",
              );
              return { isThinking: false, content: delta.text };
            }

            // Handle tool use input delta
            if (
              delta.type === "input_json_delta" &&
              delta.partial_json &&
              runTools.length > 0
            ) {
              const currentTool = runTools[runTools.length - 1];
              if (currentTool?.function) {
                currentTool.function.arguments =
                  (currentTool.function.arguments || "") + delta.partial_json;
              }
              return { isThinking: false, content: undefined };
            }

            // Handle signature delta (ignore for now)
            if (delta.type === "signature_delta") {
              console.log("[Signature] Delta received (ignored)");
              return { isThinking: false, content: undefined };
            }
          }

          // Fallback for unhandled events
          console.warn("[Anthropic] Unhandled SSE event:", chunkJson?.type);
          return { isThinking: false, content: undefined };
        },
        // processToolMessage, include tool_calls message and tool call results
        (
          requestPayload: RequestPayload,
          toolCallMessage: any,
          toolCallResult: any[],
        ) => {
          // reset index value
          index = -1;
          const assistantContent = responseContent.take();
          // @ts-ignore
          requestPayload?.messages?.splice(
            // @ts-ignore
            requestPayload?.messages?.length,
            0,
            {
              role: "assistant",
              content:
                assistantContent.length > 0
                  ? assistantContent
                  : toolCallMessage.tool_calls.map((tool: ChatMessageTool) => ({
                      type: "tool_use",
                      id: tool.id,
                      name: tool?.function?.name,
                      input: tool?.function?.arguments
                        ? JSON.parse(tool?.function?.arguments)
                        : {},
                    })),
            },
            // @ts-ignore
            ...toolCallResult.map((result) => ({
              role: "user",
              content: [
                {
                  type: "tool_result",
                  tool_use_id: result.tool_call_id,
                  content: result.content,
                },
              ],
            })),
          );
          // The follow-up request reuses this payload; move the history
          // breakpoint to the turn before the new tool results.
          Object.assign(
            requestPayload,
            applyAnthropicCacheControl(
              requestPayload as unknown as AnthropicChatRequest,
              promptCacheMode,
            ),
          );
        },
        options,
        detectAnthropicStreamTermination,
        createAnthropicStreamUsageExtractor(),
      );
    } else {
      const payload = {
        method: "POST",
        body: JSON.stringify(
          applyAnthropicCacheControl(requestBody, promptCacheMode),
        ),
        signal: controller.signal,
        headers: {
          ...getHeaders(), // get common headers
          "anthropic-version": accessStore.anthropicApiVersion,
          // do not send `anthropicApiKey` in browser!!!
          // Authorization: getAuthKey(accessStore.anthropicApiKey),
        },
      };

      try {
        controller.signal.onabort = () =>
          options.onFinish("", new Response(null, { status: 400 }));

        const res = await fetch(path, payload);
        const resJson = await res.json();

        const message = this.extractMessage(resJson);
        options.onFinish(message, res, fromAnthropicUsage(resJson?.usage));
      } catch (e) {
        console.error("failed to chat", e);
        options.onError?.(e as Error);
      }
    }
  }
  async usage() {
    return {
      used: 0,
      total: 0,
    };
  }
  async models() {
    // const provider = {
    //   id: "anthropic",
    //   providerName: "Anthropic",
    //   providerType: "anthropic",
    // };

    return [
      // {
      //   name: "claude-instant-1.2",
      //   available: true,
      //   provider,
      // },
      // {
      //   name: "claude-2.0",
      //   available: true,
      //   provider,
      // },
      // {
      //   name: "claude-2.1",
      //   available: true,
      //   provider,
      // },
      // {
      //   name: "claude-3-opus-20240229",
      //   available: true,
      //   provider,
      // },
      // {
      //   name: "claude-3-sonnet-20240229",
      //   available: true,
      //   provider,
      // },
      // {
      //   name: "claude-3-haiku-20240307",
      //   available: true,
      //   provider,
      // },
    ];
  }
  path(path: string): string {
    const accessStore = useAccessStore.getState();

    let baseUrl: string = "";

    if (accessStore.useCustomConfig) {
      baseUrl = accessStore.anthropicUrl;
    }

    // if endpoint is empty, use default endpoint
    if (baseUrl.trim().length === 0) {
      const isApp = !!getClientConfig()?.isApp;

      baseUrl = isApp ? ANTHROPIC_BASE_URL : ApiPath.Anthropic;
    }

    if (!baseUrl.startsWith("http") && !baseUrl.startsWith("/api")) {
      baseUrl = "https://" + baseUrl;
    }

    baseUrl = trimEnd(baseUrl, "/");

    // try rebuild url, when using cloudflare ai gateway in client
    return cloudflareAIGatewayUrl(`${baseUrl}/${path}`);
  }
}

function trimEnd(s: string, end = " ") {
  if (end.length === 0) return s;

  while (s.endsWith(end)) {
    s = s.slice(0, -end.length);
  }

  return s;
}
