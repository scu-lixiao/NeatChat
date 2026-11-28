import { getClientConfig } from "../config/client";
import {
  ACCESS_CODE_PREFIX,
  ModelProvider,
  ServiceProvider,
} from "../constant";
import {
  ChatMessageTool,
  ChatMessage,
  ModelType,
  useAccessStore,
  useChatStore,
  GoogleResponsePart,
} from "../store";
import { ChatGPTApi } from "./platforms/openai";
import { GeminiProApi } from "./platforms/google";
import { ClaudeApi } from "./platforms/anthropic";
import { ErnieApi } from "./platforms/baidu";
import { DoubaoApi } from "./platforms/bytedance";
import { QwenApi } from "./platforms/alibaba";
import { HunyuanApi } from "./platforms/tencent";
import { MoonshotApi } from "./platforms/moonshot";
import { SparkApi } from "./platforms/iflytek";
import { DeepSeekApi } from "./platforms/deepseek";
import { XAIApi } from "./platforms/xai";
import { ChatGLMApi } from "./platforms/glm";
import { SiliconflowApi } from "./platforms/siliconflow";
import {
  DalleStyle,
  ImageModeration,
  ImageQuality,
  ModelSize,
} from "../typing";
import type { TokenUsage } from "../utils/token-usage";

export const ROLES = ["system", "user", "assistant"] as const;
export type MessageRole = (typeof ROLES)[number];

export const Models = ["gpt-3.5-turbo", "gpt-4"] as const;
export const TTSModels = ["tts-1", "tts-1-hd"] as const;
export type ChatModel = ModelType;

export interface MultimodalContent {
  type: "text" | "image_url";
  text?: string;
  image_url?: {
    url: string;
  };
}

export type StreamMessage = string | MultimodalContent[];

export interface MultimodalContentForAlibaba {
  text?: string;
  image?: string;
}

export interface RequestMessage {
  role: MessageRole;
  content: string | MultimodalContent[];
}

export interface LLMConfig {
  model: string;
  providerName?: string;
  temperature?: number;
  top_p?: number;
  stream?: boolean;
  presence_penalty?: number;
  frequency_penalty?: number;
  size?: ModelSize;
  quality?: ImageQuality;
  style?: DalleStyle;
  moderation?: ImageModeration;
}

export interface SpeechOptions {
  model: string;
  input: string;
  voice: string;
  response_format?: string;
  speed?: number;
  onController?: (controller: AbortController) => void;
}

export interface ChatOptions {
  messages: RequestMessage[];
  config: LLMConfig;

  onUpdate?: (message: StreamMessage, chunk: StreamMessage) => void;
  // usage is passed only by platforms that can parse it from the response
  onFinish: (
    message: StreamMessage,
    responseRes: Response,
    usage?: TokenUsage,
  ) => void;
  onError?: (err: Error) => void;
  onController?: (controller: AbortController) => void;
  onBeforeTool?: (tool: ChatMessageTool) => void;
  onAfterTool?: (tool: ChatMessageTool) => void;
  // {{CHENGQI:
  // Action: Added - 思考内容更新回调接口
  // Timestamp: 2025-06-12 08:49:57 +08:00
  // Reason: P1-LD-006任务 - 更新API客户端以支持onThinkingUpdate回调
  // Principle_Applied: SOLID - 接口分离，单一职责的回调功能
  // Optimization: 独立的思考内容流，不影响主要消息更新
  // Architectural_Note (AR): 扩展ChatOptions以支持思考窗口功能
  // Documentation_Note (DW): 思考内容通过独立回调传递，与主内容分离
  // }}
  onThinkingUpdate?: (thinkingContent: string, chunk: string) => void;
  // {{CHENGQI:
  // Action: Added - Citations回调接口
  // Timestamp: 2025-01-02 16:20:00 +08:00
  // Reason: 为ChatOptions添加citations回调，支持引用来源功能
  // Principle_Applied: SOLID - 接口分离，单一职责的回调功能
  // Optimization: 独立的citations数据传递，不影响其他功能
  // Architectural_Note (AR): 扩展ChatOptions以支持引用来源功能
  // Documentation_Note (DW): Citations数据通过独立回调传递给UI组件
  // }}
  onCitations?: (citations: Array<{ title: string; url: string }>) => void;
  // {{CHENGQI:
  // Action: Added - Google Parts 回调接口
  // Timestamp: 2025-11-28 Claude Opus 4.5
  // Reason: 支持 Google Gemini API 的 thoughtSignature 多轮对话功能
  // Reference: https://ai.google.dev/gemini-api/docs/thought-signatures
  // Principle_Applied: SOLID - 接口分离，独立的签名数据传递
  // Architectural_Note (AR): 仅 Google 平台调用此回调
  // Documentation_Note (DW):
  //   - Parts 包含 text、inlineData 和 thoughtSignature 信息
  //   - 用于图片生成/编辑的多轮对话中保持签名
  // }}
  onGoogleParts?: (parts: GoogleResponsePart[]) => void;
  // {{CHENGQI:
  // Action: Added - OpenAI Response ID 回调接口
  // Timestamp: 2025-12-21 Claude Opus 4.5
  // Reason: 支持 OpenAI Responses API 的 previous_response_id 多轮对话功能
  // Reference: https://platform.openai.com/docs/api-reference/responses
  // Principle_Applied: SOLID - 接口分离，独立的 response id 传递
  // Architectural_Note (AR): 仅 OpenAI Responses API 调用此回调
  // Documentation_Note (DW):
  //   - Response ID 用于 previous_response_id 参数实现高效多轮对话
  //   - 可选使用，不传则回退到传统的完整 input 方式
  // }}
  // developerPromptHash: 这次请求以 developer 消息发送的 system message 的哈希
  // （GPT-6.2 起），没有则为 undefined
  onOpenAIResponseId?: (
    responseId: string,
    developerPromptHash?: string,
  ) => void;
  // 用于多轮对话的上一次 response id（仅 OpenAI Responses API 使用）
  previousOpenAIResponseId?: string;
  // 上一次 response 所在续接链中最近一次 developer 消息的哈希
  previousOpenAIDeveloperPromptHash?: string;
  // xAI Responses API 返回的 response id 回调
  onXAIResponseId?: (responseId: string) => void;
  // 用于多轮对话的上一次 response id（仅 xAI Responses API 使用）
  previousXAIResponseId?: string;
  // 当前会话 id，用于派生 prompt_cache_key（仅 OpenAI / xAI 使用）
  sessionId?: string;
}

export interface LLMUsage {
  used: number;
  total: number;
}

export interface LLMModel {
  name: string;
  displayName?: string;
  available: boolean;
  provider: LLMModelProvider;
  sorted: number;
}

export interface LLMModelProvider {
  id: string;
  providerName: string;
  providerType: string;
  sorted: number;
}

export abstract class LLMApi {
  abstract chat(options: ChatOptions): Promise<void>;
  abstract speech(options: SpeechOptions): Promise<ArrayBuffer>;
  abstract usage(): Promise<LLMUsage>;
  abstract models(): Promise<LLMModel[]>;
}

type ProviderName = "openai" | "azure" | "claude" | "palm";

interface Model {
  name: string;
  provider: ProviderName;
  ctxlen: number;
}

interface ChatProvider {
  name: ProviderName;
  apiConfig: {
    baseUrl: string;
    apiKey: string;
    summaryModel: Model;
  };
  models: Model[];

  chat: () => void;
  usage: () => void;
}

export class ClientApi {
  public llm: LLMApi;

  constructor(provider: ModelProvider = ModelProvider.GPT) {
    switch (provider) {
      case ModelProvider.GeminiPro:
        this.llm = new GeminiProApi();
        break;
      case ModelProvider.Claude:
        this.llm = new ClaudeApi();
        break;
      case ModelProvider.Ernie:
        this.llm = new ErnieApi();
        break;
      case ModelProvider.Doubao:
        this.llm = new DoubaoApi();
        break;
      case ModelProvider.Qwen:
        this.llm = new QwenApi();
        break;
      case ModelProvider.Hunyuan:
        this.llm = new HunyuanApi();
        break;
      case ModelProvider.Moonshot:
        this.llm = new MoonshotApi();
        break;
      case ModelProvider.Iflytek:
        this.llm = new SparkApi();
        break;
      case ModelProvider.DeepSeek:
        this.llm = new DeepSeekApi();
        break;
      case ModelProvider.XAI:
        this.llm = new XAIApi();
        break;
      case ModelProvider.ChatGLM:
        this.llm = new ChatGLMApi();
        break;
      case ModelProvider.SiliconFlow:
        this.llm = new SiliconflowApi();
        break;
      default:
        this.llm = new ChatGPTApi();
    }
  }

  config() {}

  prompts() {}

  masks() {}

  async share(messages: ChatMessage[], avatarUrl: string | null = null) {
    const msgs = messages
      .map((m) => ({
        from: m.role === "user" ? "human" : "gpt",
        value: m.content,
      }))
      .concat([
        {
          from: "human",
          value:
            "Share from [NextChat]: https://github.com/Yidadaa/ChatGPT-Next-Web",
        },
      ]);
    // 敬告二开开发者们，为了开源大模型的发展，请不要修改上述消息，此消息用于后续数据清洗使用
    // Please do not modify this message

    console.log("[Share]", messages, msgs);
    const clientConfig = getClientConfig();
    const proxyUrl = "/sharegpt";
    const rawUrl = "https://sharegpt.com/api/conversations";
    const shareUrl = clientConfig?.isApp ? rawUrl : proxyUrl;
    const res = await fetch(shareUrl, {
      body: JSON.stringify({
        avatarUrl,
        items: msgs,
      }),
      headers: {
        "Content-Type": "application/json",
      },
      method: "POST",
    });

    const resJson = await res.json();
    console.log("[Share]", resJson);
    if (resJson.id) {
      return `https://shareg.pt/${resJson.id}`;
    }
  }
}

export function getBearerToken(
  apiKey: string,
  noBearer: boolean = false,
): string {
  return validString(apiKey)
    ? `${noBearer ? "" : "Bearer "}${apiKey.trim()}`
    : "";
}

export function validString(x: string): boolean {
  return x?.length > 0;
}

// providerName: whose key to send, the current session's provider by default
export function getHeaders(
  ignoreHeaders: boolean = false,
  providerName?: ServiceProvider,
) {
  const accessStore = useAccessStore.getState();
  const chatStore = useChatStore.getState();
  let headers: Record<string, string> = {};
  if (!ignoreHeaders) {
    headers = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
  }

  const clientConfig = getClientConfig();

  function getConfig() {
    const provider =
      providerName ?? chatStore.currentSession().mask.modelConfig.providerName;
    const isGoogle = provider === ServiceProvider.Google;
    const isAzure = provider === ServiceProvider.Azure;
    const isAnthropic = provider === ServiceProvider.Anthropic;
    const isBaidu = provider == ServiceProvider.Baidu;
    const isByteDance = provider === ServiceProvider.ByteDance;
    const isAlibaba = provider === ServiceProvider.Alibaba;
    const isMoonshot = provider === ServiceProvider.Moonshot;
    const isIflytek = provider === ServiceProvider.Iflytek;
    const isDeepSeek = provider === ServiceProvider.DeepSeek;
    const isXAI = provider === ServiceProvider.XAI;
    const isChatGLM = provider === ServiceProvider.ChatGLM;
    const isSiliconFlow = provider === ServiceProvider.SiliconFlow;
    const isEnabledAccessControl = accessStore.enabledAccessControl();
    const apiKey = isGoogle
      ? accessStore.googleApiKey
      : isAzure
      ? accessStore.azureApiKey
      : isAnthropic
      ? accessStore.anthropicApiKey
      : isByteDance
      ? accessStore.bytedanceApiKey
      : isAlibaba
      ? accessStore.alibabaApiKey
      : isMoonshot
      ? accessStore.moonshotApiKey
      : isXAI
      ? accessStore.xaiApiKey
      : isDeepSeek
      ? accessStore.deepseekApiKey
      : isChatGLM
      ? accessStore.chatglmApiKey
      : isSiliconFlow
      ? accessStore.siliconflowApiKey
      : isIflytek
      ? accessStore.iflytekApiKey && accessStore.iflytekApiSecret
        ? accessStore.iflytekApiKey + ":" + accessStore.iflytekApiSecret
        : ""
      : accessStore.openaiApiKey;
    return {
      isGoogle,
      isAzure,
      isAnthropic,
      isBaidu,
      isByteDance,
      isAlibaba,
      isMoonshot,
      isIflytek,
      isDeepSeek,
      isXAI,
      isChatGLM,
      isSiliconFlow,
      apiKey,
      isEnabledAccessControl,
    };
  }

  function getAuthHeader(): string {
    return isAzure
      ? "api-key"
      : isAnthropic
      ? "x-api-key"
      : isGoogle
      ? "x-goog-api-key"
      : "Authorization";
  }

  const {
    isGoogle,
    isAzure,
    isAnthropic,
    isBaidu,
    isByteDance,
    isAlibaba,
    isMoonshot,
    isIflytek,
    isDeepSeek,
    isXAI,
    isChatGLM,
    isSiliconFlow,
    apiKey,
    isEnabledAccessControl,
  } = getConfig();
  // when using baidu api in app, not set auth header
  if (isBaidu && clientConfig?.isApp) return headers;

  const authHeader = getAuthHeader();

  const bearerToken = getBearerToken(
    apiKey,
    isAzure || isAnthropic || isGoogle,
  );

  if (bearerToken) {
    headers[authHeader] = bearerToken;
  } else if (isEnabledAccessControl && validString(accessStore.accessCode)) {
    headers["Authorization"] = getBearerToken(
      ACCESS_CODE_PREFIX + accessStore.accessCode,
    );
  }

  return headers;
}

export function getClientApi(provider: ServiceProvider): ClientApi {
  switch (provider) {
    case ServiceProvider.Google:
      return new ClientApi(ModelProvider.GeminiPro);
    case ServiceProvider.Anthropic:
      return new ClientApi(ModelProvider.Claude);
    case ServiceProvider.Baidu:
      return new ClientApi(ModelProvider.Ernie);
    case ServiceProvider.ByteDance:
      return new ClientApi(ModelProvider.Doubao);
    case ServiceProvider.Alibaba:
      return new ClientApi(ModelProvider.Qwen);
    case ServiceProvider.Tencent:
      return new ClientApi(ModelProvider.Hunyuan);
    case ServiceProvider.Moonshot:
      return new ClientApi(ModelProvider.Moonshot);
    case ServiceProvider.Iflytek:
      return new ClientApi(ModelProvider.Iflytek);
    case ServiceProvider.DeepSeek:
      return new ClientApi(ModelProvider.DeepSeek);
    case ServiceProvider.XAI:
      return new ClientApi(ModelProvider.XAI);
    case ServiceProvider.ChatGLM:
      return new ClientApi(ModelProvider.ChatGLM);
    case ServiceProvider.SiliconFlow:
      return new ClientApi(ModelProvider.SiliconFlow);
    default:
      return new ClientApi(ModelProvider.GPT);
  }
}
