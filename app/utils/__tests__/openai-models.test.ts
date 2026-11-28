import { jest } from "@jest/globals";
import type { ChatOptions } from "../../client/api";
import { ChatGPTApi } from "../../client/platforms/openai";
import { createMessage, useChatStore } from "../../store/chat";
import type { ModelConfig } from "../../store/config";
import {
  DEFAULT_OPENAI_MODEL,
  KnowledgeCutOffDate,
  OPENAI_IMAGE_MODELS,
  OPENAI_REASONING_MODELS,
  REQUEST_TIMEOUT_MS_FOR_THINKING,
  SUMMARIZE_MODEL,
  ServiceProvider,
} from "../../constant";
import { hash } from "../hmac";
import {
  getTimeoutMSByModel,
  isGPT5ImageGenModel,
  isOpenAIImagesApiModel,
  isVisionModel,
} from "../../utils";

describe("OpenAI GPT-5.6 models", () => {
  const gpt56Models = [
    "gpt-5.6",
    "gpt-5.6-sol",
    "gpt-5.6-terra",
    "gpt-5.6-luna",
  ];

  test("registers the current GPT-5.6 model series", () => {
    expect(OPENAI_REASONING_MODELS).toEqual(
      expect.arrayContaining(gpt56Models),
    );
  });

  test("uses the February 2026 knowledge cutoff", () => {
    for (const model of gpt56Models) {
      expect(KnowledgeCutOffDate[model]).toBe("2026-02");
    }
  });
});

describe("OpenAI GPT-6 flagship models", () => {
  const gpt6Models = ["gpt-6-astra", "gpt-6-sol", "gpt-6-luna"];

  test("registers the current GPT-6 model family", () => {
    expect(OPENAI_REASONING_MODELS).toEqual(expect.arrayContaining(gpt6Models));
  });

  test("uses the documented knowledge cutoffs", () => {
    expect(KnowledgeCutOffDate["gpt-6-astra"]).toBe("2026-04");
    expect(KnowledgeCutOffDate["gpt-6-sol"]).toBe("2026-04");
    expect(KnowledgeCutOffDate["gpt-6-luna"]).toBe("2026-05");
  });

  test("supports vision and native image generation", () => {
    for (const model of gpt6Models) {
      expect(isVisionModel(model)).toBe(true);
      expect(isGPT5ImageGenModel(model)).toBe(true);
    }
  });

  test("uses the extended thinking timeout", () => {
    for (const model of gpt6Models) {
      expect(getTimeoutMSByModel(model)).toBe(REQUEST_TIMEOUT_MS_FOR_THINKING);
    }
  });
});

describe("OpenAI GPT-6.1 and GPT-6.2 models", () => {
  const models = ["gpt-6.1-terra", "gpt-6.2-astra", "gpt-6.2-sol"];

  test("registers the models without changing the default models", () => {
    expect(OPENAI_REASONING_MODELS).toEqual(expect.arrayContaining(models));
    expect(DEFAULT_OPENAI_MODEL).toBe("gpt-5.4");
    expect(SUMMARIZE_MODEL).toBe("gpt-5.4-mini");
  });

  test("uses the documented knowledge cutoffs", () => {
    expect(KnowledgeCutOffDate["gpt-6.1-terra"]).toBe("2026-06");
    expect(KnowledgeCutOffDate["gpt-6.2-astra"]).toBe("2026-05");
    expect(KnowledgeCutOffDate["gpt-6.2-sol"]).toBe("2026-06");
  });

  test("supports vision, native image generation and the thinking timeout", () => {
    for (const model of models) {
      expect(isVisionModel(model)).toBe(true);
      expect(isGPT5ImageGenModel(model)).toBe(true);
      expect(getTimeoutMSByModel(model)).toBe(REQUEST_TIMEOUT_MS_FOR_THINKING);
    }
  });
});

async function captureResponsesPayload(
  model: string,
  modelConfig: Partial<ModelConfig>,
  chatOptions: Partial<ChatOptions> = {},
  responseJson?: unknown,
) {
  const fetchMock = global.fetch as jest.Mock;
  fetchMock.mockClear();
  if (responseJson !== undefined) {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: () => Promise.resolve(responseJson),
      text: () => Promise.resolve(JSON.stringify(responseJson)),
    } as never);
  }

  // The platform reads the current session's mask config; override it there
  // without writing to the persisted chat store.
  const chatState = useChatStore.getState();
  const session = chatState.currentSession();
  const currentSession = jest.spyOn(chatState, "currentSession");
  currentSession.mockReturnValue({
    ...session,
    mask: {
      ...session.mask,
      modelConfig: { ...session.mask.modelConfig, ...modelConfig },
    },
  });

  try {
    await new ChatGPTApi().chat({
      messages: [{ role: "user", content: "hello" }],
      config: { model, providerName: "OpenAI", stream: false },
      onFinish: () => {},
      onError: () => {},
      ...chatOptions,
    });
  } finally {
    currentSession.mockRestore();
  }

  const chatCall = fetchMock.mock.calls.find(([url]) =>
    String(url).includes("responses"),
  ) as [string, RequestInit] | undefined;
  if (!chatCall) throw new Error(`no Responses request for ${model}`);
  return JSON.parse(chatCall[1].body as string);
}

describe("OpenAI GPT-6.1 and GPT-6.2 reasoning payloads", () => {
  test.each(["gpt-6.2-astra", "gpt-6.2-sol"])(
    "%s falls back from none to low and sends no sampling parameters",
    async (model) => {
      const payload = await captureResponsesPayload(model, {
        reasoningEffort: "none",
        temperature: 0.5,
        top_p: 0.9,
      });

      expect(payload.reasoning.effort).toBe("low");
      expect(payload).not.toHaveProperty("temperature");
      expect(payload).not.toHaveProperty("top_p");
    },
  );

  test.each(["gpt-6.1-terra", "gpt-6.2-astra", "gpt-6.2-sol"])(
    "%s accepts max effort and defaults to medium",
    async (model) => {
      const maxPayload = await captureResponsesPayload(model, {
        reasoningEffort: "max",
      });
      expect(maxPayload.reasoning.effort).toBe("max");

      const autoPayload = await captureResponsesPayload(model, {
        reasoningEffort: "auto",
      });
      expect(autoPayload.reasoning.effort).toBe("medium");
    },
  );

  test("gpt-6.1-terra keeps the none effort", async () => {
    const payload = await captureResponsesPayload("gpt-6.1-terra", {
      reasoningEffort: "none",
    });

    expect(payload.reasoning.effort).toBe("none");
  });
});

describe("OpenAI GPT-6.2 system message placement", () => {
  const SYSTEM_PROMPT = "You are a helpful assistant.";
  const systemHash = hash(JSON.stringify([SYSTEM_PROMPT]));
  const chainedMessages: ChatOptions["messages"] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: "first question" },
    { role: "assistant", content: "first answer" },
    { role: "user", content: "second question" },
  ];

  test("sends the system prompt as the first developer message", async () => {
    const payload = await captureResponsesPayload(
      "gpt-6.2-sol",
      {},
      {
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: "hello" },
        ],
      },
    );

    expect(payload).not.toHaveProperty("instructions");
    expect(payload.input).toEqual([
      { role: "developer", content: SYSTEM_PROMPT },
      { role: "user", content: "hello" },
    ]);
  });

  test("keeps top-level instructions for GPT-6 models before 6.2", async () => {
    const payload = await captureResponsesPayload(
      "gpt-6-sol",
      {},
      {
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: "hello" },
        ],
      },
    );

    expect(payload.instructions).toBe(SYSTEM_PROMPT);
    expect(payload.input).toEqual([{ role: "user", content: "hello" }]);
  });

  test("joins every system message into instructions for older models", async () => {
    const payload = await captureResponsesPayload(
      "gpt-6-sol",
      {},
      {
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "system", content: "Long-term memory summary." },
          { role: "user", content: "hello" },
        ],
      },
    );

    expect(payload.instructions).toBe(
      `${SYSTEM_PROMPT}\n\nLong-term memory summary.`,
    );
  });

  test("sends every system message as a developer message on GPT-6.2", async () => {
    const payload = await captureResponsesPayload(
      "gpt-6.2-sol",
      {},
      {
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "system", content: "Long-term memory summary." },
          { role: "user", content: "hello" },
        ],
      },
    );

    expect(payload).not.toHaveProperty("instructions");
    expect(payload.input).toEqual([
      { role: "developer", content: SYSTEM_PROMPT },
      { role: "developer", content: "Long-term memory summary." },
      { role: "user", content: "hello" },
    ]);
  });

  test("does not resend an unchanged system prompt on a chained turn", async () => {
    const payload = await captureResponsesPayload(
      "gpt-6.2-astra",
      {},
      {
        messages: chainedMessages,
        previousOpenAIResponseId: "resp_1",
        previousOpenAIDeveloperPromptHash: systemHash,
      },
    );

    expect(payload.previous_response_id).toBe("resp_1");
    expect(payload).not.toHaveProperty("instructions");
    expect(payload.input).toEqual([
      { role: "user", content: "second question" },
    ]);
  });

  test.each([
    ["the chain started on another model", undefined],
    ["the system prompt changed", "outdated-hash"],
  ])(
    "appends the system prompt before the new turn when %s",
    async (_case, previousHash) => {
      const payload = await captureResponsesPayload(
        "gpt-6.2-astra",
        {},
        {
          messages: chainedMessages,
          previousOpenAIResponseId: "resp_1",
          previousOpenAIDeveloperPromptHash: previousHash,
        },
      );

      expect(payload.previous_response_id).toBe("resp_1");
      expect(payload.input).toEqual([
        { role: "developer", content: SYSTEM_PROMPT },
        { role: "user", content: "second question" },
      ]);
    },
  );

  test("reports the developer prompt hash with the response id", async () => {
    const onOpenAIResponseId = jest.fn();
    await captureResponsesPayload(
      "gpt-6.2-sol",
      {},
      {
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: "hello" },
        ],
        onOpenAIResponseId,
      },
      { id: "resp_2", output: [] },
    );

    expect(onOpenAIResponseId).toHaveBeenCalledWith("resp_2", systemHash);
  });

  test("reports no hash for models that use instructions", async () => {
    const onOpenAIResponseId = jest.fn();
    await captureResponsesPayload(
      "gpt-6-sol",
      {},
      {
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: "hello" },
        ],
        onOpenAIResponseId,
      },
      { id: "resp_3", output: [] },
    );

    expect(onOpenAIResponseId).toHaveBeenCalledWith("resp_3", undefined);
  });
});

describe("OpenAI GPT Image 2.5", () => {
  const models = ["gpt-image-2.5-sunburst", "gpt-image-2.5-flare"];

  test("registers all Images API models with image capabilities", () => {
    for (const model of models) {
      expect(OPENAI_IMAGE_MODELS).toContain(model);
      expect(isOpenAIImagesApiModel(model)).toBe(true);
      expect(isVisionModel(model)).toBe(true);
    }
  });
});

describe("Chat store developer prompt hash", () => {
  test("hands the stored hash to the next chained request and saves the new one", async () => {
    let captured: ChatOptions | undefined;
    const chatSpy = jest
      .spyOn(ChatGPTApi.prototype, "chat")
      .mockImplementation(async (options: ChatOptions) => {
        captured = options;
      });
    const savedSessions = useChatStore.getState().sessions;

    try {
      const store = useChatStore.getState();
      store.updateTargetSession(store.currentSession(), (session) => {
        session.mask.modelConfig = {
          ...session.mask.modelConfig,
          model: "gpt-6.2-sol",
          providerName: ServiceProvider.OpenAI,
        };
        session.messages = [
          createMessage({ role: "user", content: "first question" }),
          createMessage({
            role: "assistant",
            content: "first answer",
            openaiResponseId: "resp_1",
            openaiDeveloperPromptHash: "hash_1",
          }),
        ];
      });

      await useChatStore.getState().onUserInput("second question");

      expect(captured?.previousOpenAIResponseId).toBe("resp_1");
      expect(captured?.previousOpenAIDeveloperPromptHash).toBe("hash_1");

      captured?.onOpenAIResponseId?.("resp_2", "hash_2");
      expect(useChatStore.getState().currentSession().messages.at(-1)).toEqual(
        expect.objectContaining({
          role: "assistant",
          openaiResponseId: "resp_2",
          openaiDeveloperPromptHash: "hash_2",
        }),
      );
    } finally {
      chatSpy.mockRestore();
      useChatStore.setState({ sessions: savedSessions });
    }
  });
});
