import {
  DEFAULT_MODELS,
  ServiceProvider,
  VISION_MODEL_REGEXES,
} from "../../constant";
import {
  buildAnthropicSamplingConfig,
  buildAnthropicThinkingConfig,
  resolveAnthropicMaxTokens,
} from "../../client/platforms/anthropic";

describe("Anthropic current model registry", () => {
  test.each([
    "claude-fable-5-2",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-sonnet-5",
    "claude-haiku-5-5",
    "claude-haiku-4-5",
  ])("registers %s as a built-in Anthropic model", (modelName) => {
    const model = DEFAULT_MODELS.find((item) => item.name === modelName);

    expect(model).toBeDefined();
    expect(model?.available).toBe(true);
    expect(model?.provider.providerName).toBe(ServiceProvider.Anthropic);
    expect(model?.provider.providerType).toBe("anthropic");
  });

  test.each([
    "claude-fable-5-2",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-sonnet-5",
    "claude-haiku-5-5",
  ])("recognizes %s as vision-capable", (modelName) => {
    expect(VISION_MODEL_REGEXES.some((regex) => regex.test(modelName))).toBe(
      true,
    );
  });
});

describe("Anthropic current model request configuration", () => {
  test("uses always-on adaptive thinking with the Opus 5.5 default effort", () => {
    expect(
      buildAnthropicThinkingConfig("claude-opus-5-5", 4000, "none"),
    ).toEqual({
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "medium" },
    });
    expect(buildAnthropicSamplingConfig("claude-opus-5-5", 0.5)).toEqual({});
    expect(resolveAnthropicMaxTokens("claude-opus-5-5", 256000)).toBe(128000);
  });

  test("uses adaptive thinking for Sonnet 5 and limits Haiku 4.5 output", () => {
    expect(
      buildAnthropicThinkingConfig("claude-sonnet-5", 4000, "high"),
    ).toEqual({
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "high" },
    });
    expect(buildAnthropicSamplingConfig("claude-sonnet-5", 0.5)).toEqual({});
    expect(resolveAnthropicMaxTokens("claude-haiku-4-5", 128000)).toBe(64000);
  });
});

describe("Claude Fable 5.2 request configuration", () => {
  test("keeps thinking on and defaults to high effort", () => {
    expect(
      buildAnthropicThinkingConfig("claude-fable-5-2", 4000, "none"),
    ).toEqual({
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "high" },
    });
    expect(
      buildAnthropicThinkingConfig("claude-fable-5-2", 4000, "auto"),
    ).toEqual({
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "high" },
    });
  });

  test.each(["xhigh", "max"] as const)("passes %s effort through", (effort) => {
    expect(
      buildAnthropicThinkingConfig("claude-fable-5-2", 4000, effort),
    ).toEqual({
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort },
    });
  });

  test("omits sampling and caps output at 128K", () => {
    expect(buildAnthropicSamplingConfig("claude-fable-5-2", 0.5)).toEqual({});
    expect(resolveAnthropicMaxTokens("claude-fable-5-2", 256000)).toBe(128000);
  });
});

describe("Claude Sonnet 5.5 request configuration", () => {
  test("turns off up-front thinking with between_tools instead of disabled", () => {
    expect(
      buildAnthropicThinkingConfig("claude-sonnet-5-5", 4000, "none"),
    ).toEqual({
      thinking: { type: "between_tools" },
    });
  });

  test("uses adaptive thinking with a high default effort", () => {
    expect(
      buildAnthropicThinkingConfig("claude-sonnet-5-5", 4000, "auto"),
    ).toEqual({
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "high" },
    });
  });

  test.each(["xhigh", "max"] as const)("passes %s effort through", (effort) => {
    expect(
      buildAnthropicThinkingConfig("claude-sonnet-5-5", 4000, effort),
    ).toEqual({
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort },
    });
  });

  test("omits sampling and caps output at 128K", () => {
    expect(buildAnthropicSamplingConfig("claude-sonnet-5-5", 0.5)).toEqual({});
    expect(resolveAnthropicMaxTokens("claude-sonnet-5-5", 256000)).toBe(128000);
  });
});

describe("Claude Haiku 5.5 request configuration", () => {
  test("sends disabled thinking explicitly because omitting it runs adaptive", () => {
    expect(
      buildAnthropicThinkingConfig("claude-haiku-5-5", 4000, "none"),
    ).toEqual({
      thinking: { type: "disabled" },
    });
  });

  test("uses adaptive thinking with a medium default effort", () => {
    expect(
      buildAnthropicThinkingConfig("claude-haiku-5-5", 4000, "auto"),
    ).toEqual({
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort: "medium" },
    });
  });

  test.each(["xhigh", "max"] as const)("passes %s effort through", (effort) => {
    expect(
      buildAnthropicThinkingConfig("claude-haiku-5-5", 4000, effort),
    ).toEqual({
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort },
    });
  });

  test("omits sampling and allows 128K output unlike Haiku 4.5", () => {
    expect(buildAnthropicSamplingConfig("claude-haiku-5-5", 0.5)).toEqual({});
    expect(resolveAnthropicMaxTokens("claude-haiku-5-5", 256000)).toBe(128000);
    expect(resolveAnthropicMaxTokens("claude-haiku-5-5", 100000)).toBe(100000);
  });
});

describe("Claude Opus 5.5 and Sonnet 5 effort levels", () => {
  test.each([
    ["claude-opus-5-5", "xhigh"],
    ["claude-opus-5-5", "max"],
    ["claude-sonnet-5", "xhigh"],
    ["claude-sonnet-5", "max"],
  ] as const)("%s accepts %s effort", (model, effort) => {
    expect(buildAnthropicThinkingConfig(model, 4000, effort)).toEqual({
      thinking: { type: "adaptive", display: "summarized" },
      output_config: { effort },
    });
  });

  test("Sonnet 5 sends disabled thinking because omitting it runs adaptive", () => {
    expect(
      buildAnthropicThinkingConfig("claude-sonnet-5", 4000, "none"),
    ).toEqual({
      thinking: { type: "disabled" },
    });
  });
});
