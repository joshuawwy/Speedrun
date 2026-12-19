import { describe, expect, it } from "vitest";
import type { AgentId } from "../agents.ts";
import { MODEL_CHOICE } from "../models.ts";
import { buildGatewayChatPayload } from "./gateway-payload.ts";
import {
  assertGatewayPayloadRouting,
  GATEWAY_ONLY_BY_VENDOR,
  GatewayRoutingError,
  routeGatewayRequest,
} from "./routing.ts";
import type { ModelRequest, ToolRequest } from "./types.ts";

const inputSchema = "input_schema";
const maxTokens = "max_tokens";
const toolChoice = "tool_choice";
const makeRequest = (agent: AgentId, overrides: Partial<ModelRequest> = {}): ModelRequest => ({
  agent,
  model: MODEL_CHOICE[agent].model,
  system: "Follow the rules.",
  user: "Do the task.",
  maxTokens: 1000,
  label: `test-${agent}`,
  ...overrides,
});

describe("buildGatewayChatPayload and assertGatewayPayloadRouting", () => {
  it("builds plain and structured tool payloads with providerOptions.gateway", () => {
    const structured: ToolRequest = {
      ...makeRequest("scriptAccuracyJudge"),
      thinking: { effort: "high" },
      tool: {
        name: "submit_verdict",
        description: "Submit accuracy verdict.",
        [inputSchema]: {
          type: "object",
          properties: { pass: { type: "boolean" } },
          required: ["pass"],
        },
      },
    };
    const routing = routeGatewayRequest(structured);
    const payload = buildGatewayChatPayload(structured, routing);
    expect(payload).toMatchObject({
      model: "openai/gpt-6.2-astra",
      [maxTokens]: 1000,
      reasoning: { effort: "high" },
      providerOptions: {
        gateway: { only: ["openai"], zeroDataRetention: true },
      },
      tools: [
        {
          type: "function",
          function: { name: "submit_verdict" },
        },
      ],
      [toolChoice]: { type: "function", function: { name: "submit_verdict" } },
    });
    expect(() => assertGatewayPayloadRouting(payload, routing)).not.toThrow();
  });

  it("refuses payloads missing routing, with wrong providers, or violating batch/ZDR rules", () => {
    const cases: Array<{
      label: string;
      payload: Parameters<typeof assertGatewayPayloadRouting>[0];
      context?: Partial<Parameters<typeof assertGatewayPayloadRouting>[1]>;
    }> = [
      {
        label: "same-company model with correct pins but different from the configured choice",
        payload: {
          model: "anthropic/claude-fable-5.2",
          providerOptions: { gateway: { only: ["anthropic", "bedrock"] } },
        },
      },
      {
        label: "missing providerOptions on Claude",
        payload: { model: "anthropic/claude-fable-5.2" },
      },
      {
        label: "empty only array on Claude",
        payload: {
          model: "anthropic/claude-fable-5.2",
          providerOptions: { gateway: { only: [] } },
        },
      },
      {
        label: "Claude routed to vertex",
        payload: {
          model: "anthropic/claude-fable-5.2",
          providerOptions: { gateway: { only: ["anthropic", "vertex"] } },
        },
      },
      {
        label: "Claude missing bedrock in pin",
        payload: {
          model: "anthropic/claude-fable-5.2",
          providerOptions: { gateway: { only: ["anthropic"] } },
        },
      },
      {
        label: "OpenAI routed to azure",
        payload: {
          model: "openai/gpt-6.2-astra",
          providerOptions: { gateway: { only: ["openai", "azure"] } },
        },
      },
      {
        label: "live checker missing zeroDataRetention",
        payload: {
          model: "openai/gpt-6.2-astra",
          providerOptions: { gateway: { only: [...GATEWAY_ONLY_BY_VENDOR.openai] } },
        },
        context: { isChecker: true, batch: false },
      },
      {
        label: "batch carrying learner text",
        payload: {
          model: "anthropic/claude-fable-5.2",
          providerOptions: { gateway: { only: [...GATEWAY_ONLY_BY_VENDOR.anthropic] } },
        },
        context: { batch: true, carriesLearnerText: true },
      },
      {
        label: "batch setting zeroDataRetention",
        payload: {
          model: "openai/gpt-6.2-astra",
          providerOptions: {
            gateway: { only: [...GATEWAY_ONLY_BY_VENDOR.openai], zeroDataRetention: true },
          },
        },
        context: { batch: true },
      },
      {
        label: "mistral in batch",
        payload: {
          model: "mistral/mistral-large-3",
          providerOptions: { gateway: { only: [...GATEWAY_ONLY_BY_VENDOR.mistral] } },
        },
        context: { batch: true },
      },
      {
        label: "disallowed google vendor",
        payload: {
          model: "google/gemini-3-pro",
          providerOptions: { gateway: { only: ["google"] } },
        },
      },
    ];
    for (const item of cases) {
      const agent = item.payload.model.startsWith("openai/")
        ? "scriptAccuracyJudge"
        : "scriptWriter";
      const route = { ...routeGatewayRequest(makeRequest(agent)), ...item.context };
      expect(() => assertGatewayPayloadRouting(item.payload, route), item.label).toThrow(
        GatewayRoutingError,
      );
    }
  });
});

describe("gateway payload extras", () => {
  const imageUrl = "image_url";
  const numResults = "num_results";

  it("sends the checked picture to the image checker as an image part", () => {
    const request = makeRequest("imageChecker", {
      images: [{ mediaType: "image/png", data: Uint8Array.from([1, 2, 3]) }],
    });
    const payload = buildGatewayChatPayload(request, routeGatewayRequest(request));
    expect(payload.messages[1]?.content).toEqual([
      { type: "text", text: "Do the task." },
      { type: "image_url", [imageUrl]: { url: "data:image/png;base64,AQID" } },
    ]);
  });

  it("asks for an Exa search with the gateway server tool, forced on the first turn", () => {
    const request = makeRequest("searcher", { webSearch: { query: "cell biology", results: 10 } });
    const payload = buildGatewayChatPayload(request, routeGatewayRequest(request));
    expect(payload.tools).toEqual([
      { type: "vercel:exa_search", config: { query: "cell biology", [numResults]: 10 } },
    ]);
    expect(payload[toolChoice]).toBe("required");
  });

  it("refuses a web search that also forces a function tool", () => {
    const request: ToolRequest = {
      ...makeRequest("searcher", { webSearch: { query: "cells", results: 10 } }),
      tool: { name: "hits", description: "Hits", [inputSchema]: { type: "object" } },
    };
    expect(() => buildGatewayChatPayload(request, routeGatewayRequest(request))).toThrow(
      GatewayRoutingError,
    );
  });
});
