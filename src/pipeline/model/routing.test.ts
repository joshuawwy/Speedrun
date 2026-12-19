import { describe, expect, it } from "vitest";
import type { AgentId } from "../agents.ts";
import { CHECKS, MODEL_CHOICE, type ModelChoiceTable, SERVICE_MODELS } from "../models.ts";
import { GatewayRoutingError, gatewayVendorOf, routeGatewayRequest } from "./routing.ts";
import type { ModelRequest } from "./types.ts";

const makeRequest = (agent: AgentId, overrides: Partial<ModelRequest> = {}): ModelRequest => ({
  agent,
  model: MODEL_CHOICE[agent].model,
  system: "Follow the rules.",
  user: "Do the task.",
  maxTokens: 1000,
  label: `test-${agent}`,
  ...overrides,
});

describe("gatewayVendorOf", () => {
  it("accepts gateway ids for allowed vendors", () => {
    for (const [model, expected] of [
      ["anthropic/claude-fable-5.2", "anthropic"],
      ["anthropic/claude-opus-5.5", "anthropic"],
      ["anthropic/claude-sonnet-5.5", "anthropic"],
      ["anthropic/claude-haiku-5.5", "anthropic"],
      ["anthropic/claude-no-such-model", "anthropic"],
      ["openai/gpt-6.2-astra", "openai"],
      ["mistral/mistral-large-3", "mistral"],
    ] as const) {
      expect(gatewayVendorOf(model), model).toBe(expected);
    }
  });

  it("refuses disallowed vendors, bare ids and vendor/model mismatches", () => {
    for (const model of [
      "",
      "claude-fable-5-2",
      "gpt-6.2-astra",
      "mistral-large-3",
      "anthropic/",
      "/claude-fable-5.2",
      "google/gemini-3-pro",
      "vertex/claude-fable-5.2",
      "deepseek/deepseek-r1",
      "xai/grok-4",
      "bedrock/claude-fable-5.2",
      "azure/gpt-6.2-astra",
      "openai/claude-fable-5.2",
      "openai/claude-fable-5-2",
      "anthropic/gpt-6.2-astra",
      "mistral/gpt-6.2-astra",
    ]) {
      expect(gatewayVendorOf(model), model).toBeNull();
    }
  });
});

describe("routeGatewayRequest across all 25 agents in MODEL_CHOICE", () => {
  const allAgents = Object.keys(MODEL_CHOICE) as AgentId[];

  it("pins every Claude call to anthropic/bedrock, every OpenAI call to openai, and sets ZDR on every live checker", () => {
    for (const agent of allAgents) {
      const routing = routeGatewayRequest(makeRequest(agent));
      const row = MODEL_CHOICE[agent];
      expect(routing.vendor, agent).toBe(row.vendor);
      expect(routing.batch, agent).toBe(false);
      if (row.vendor === "anthropic") {
        expect(routing.providerOptions.gateway.only, agent).toEqual(["anthropic", "bedrock"]);
      } else {
        expect(routing.providerOptions.gateway.only, agent).toEqual(["openai"]);
      }
      if (CHECKS.some((pair) => pair.checkedBy === agent)) {
        expect(routing.providerOptions.gateway.zeroDataRetention, agent).toBe(true);
      } else {
        expect(routing.providerOptions.gateway.zeroDataRetention, agent).toBeUndefined();
      }
    }
  });

  it("applies live dispatch policy even when a batchable job asks for batch", () => {
    for (const agent of allAgents.filter((agent) => MODEL_CHOICE[agent].batchable)) {
      const routing = routeGatewayRequest(makeRequest(agent, { batch: true }));
      expect(routing.batch).toBe(false);
      expect(routing.providerOptions.gateway.zeroDataRetention).toBe(
        CHECKS.some((pair) => pair.checkedBy === agent) ? true : undefined,
      );
    }
  });

  it("keeps non-batchable agents live even when batch is requested", () => {
    for (const agent of [
      "scriptWriter",
      "surgicalEditor",
      "searcher",
      "scriptAccuracyJudge",
    ] as const) {
      const routing = routeGatewayRequest(makeRequest(agent, { batch: true }));
      expect(routing.batch, agent).toBe(false);
    }
  });

  it("never batches calls carrying learner-typed text and sends them live with zeroDataRetention", () => {
    const learnerAgents: AgentId[] = [
      "classifier",
      "scoper",
      "freeResponseGrader",
      "editAgent",
      "correctionChecker",
    ];
    for (const agent of learnerAgents) {
      const routing = routeGatewayRequest(makeRequest(agent, { batch: true }));
      expect(routing.batch, agent).toBe(false);
      expect(routing.carriesLearnerText, agent).toBe(true);
      expect(routing.providerOptions.gateway.zeroDataRetention, agent).toBe(true);
    }
    const flaggedCourseAgent = routeGatewayRequest(
      makeRequest("atomExtractor", { batch: true, carriesLearnerText: true }),
    );
    expect(flaggedCourseAgent.batch).toBe(false);
    expect(flaggedCourseAgent.carriesLearnerText).toBe(true);
    expect(flaggedCourseAgent.providerOptions.gateway.zeroDataRetention).toBe(true);
  });
});

describe("routeGatewayRequest two-company rule and vendor guards", () => {
  it("refuses any checker routed to its writer's company before sending", () => {
    const violations: Array<{
      agent: AgentId;
      model: string;
      writerVendor?: "anthropic" | "openai";
    }> = [
      { agent: "scriptAccuracyJudge", model: "anthropic/claude-fable-5.2" },
      { agent: "atomJudge", model: "anthropic/claude-opus-5.5" },
      { agent: "pageVerifier", model: "anthropic/claude-fable-5.2" },
      { agent: "coverageExaminer", model: "anthropic/claude-fable-5.2" },
      { agent: "coherenceReviewer", model: "anthropic/claude-fable-5.2" },
      { agent: "questionSolver", model: "anthropic/claude-fable-5.2" },
      { agent: "sealedSetWriter", model: "anthropic/claude-fable-5.2" },
      { agent: "correctionChecker", model: "anthropic/claude-fable-5.2" },
      { agent: "imageChecker", model: "openai/gpt-6.2-astra" },
      { agent: "scriptAccuracyJudge", model: "openai/gpt-6.2-astra", writerVendor: "openai" },
    ];
    for (const bad of violations) {
      expect(
        () =>
          routeGatewayRequest(
            makeRequest(bad.agent, {
              model: bad.model,
              ...(bad.writerVendor ? { writerVendor: bad.writerVendor } : {}),
            }),
          ),
        `${bad.agent} -> ${bad.model}`,
      ).toThrow(GatewayRoutingError);
    }
  });

  it("refuses a writer routed to its checker's company before sending", () => {
    for (const agent of [
      "scriptWriter",
      "surgicalEditor",
      "atomExtractor",
      "organizer",
      "questionWriter",
      "pageTranscriber",
      "searcher",
    ] as const) {
      expect(
        () => routeGatewayRequest(makeRequest(agent, { model: "openai/gpt-6.2-astra" })),
        agent,
      ).toThrow(GatewayRoutingError);
    }
  });

  it("allows BYO checker swap when writerVendor is openai and checker is anthropic", () => {
    const choice: ModelChoiceTable = {
      ...MODEL_CHOICE,
      scriptWriter: MODEL_CHOICE.atomJudge,
      surgicalEditor: MODEL_CHOICE.atomJudge,
      scriptAccuracyJudge: MODEL_CHOICE.scriptWriter,
    };
    const routing = routeGatewayRequest(
      makeRequest("scriptAccuracyJudge", {
        model: "anthropic/claude-opus-5.5",
        writerVendor: "openai",
      }),
      { choice },
    );
    expect(routing.vendor).toBe("anthropic");
    expect(routing.providerOptions.gateway).toEqual({
      only: ["anthropic", "bedrock"],
      zeroDataRetention: true,
    });
  });

  it("refuses Anthropic-only learner-text agents on OpenAI or Mistral", () => {
    for (const agent of ["classifier", "scoper", "freeResponseGrader", "editAgent"] as const) {
      expect(
        () => routeGatewayRequest(makeRequest(agent, { model: "openai/gpt-6.2-astra" })),
        `${agent} on openai`,
      ).toThrow(GatewayRoutingError);
      expect(
        () =>
          routeGatewayRequest(makeRequest(agent, { model: SERVICE_MODELS.standbyChecker.model }), {
            standbyCheckerEnabled: true,
          }),
        `${agent} on mistral`,
      ).toThrow(GatewayRoutingError);
    }
  });

  it("refuses non-checker calls carrying learner text on OpenAI", () => {
    const openaiChoice: ModelChoiceTable = {
      ...MODEL_CHOICE,
      outliner: { ...MODEL_CHOICE.outliner, vendor: "openai", model: "openai/gpt-6.2-astra" },
    };
    expect(() =>
      routeGatewayRequest(
        makeRequest("outliner", { model: "openai/gpt-6.2-astra", carriesLearnerText: true }),
        { choice: openaiChoice },
      ),
    ).toThrow(GatewayRoutingError);
  });

  it("gates Mistral standby checker until standbyCheckerEnabled is true and keeps it live only", () => {
    const standby = makeRequest("scriptAccuracyJudge", {
      model: SERVICE_MODELS.standbyChecker.model,
      batch: true,
    });
    expect(() => routeGatewayRequest(standby)).toThrow(GatewayRoutingError);
    const choice: ModelChoiceTable = {
      ...MODEL_CHOICE,
      scriptAccuracyJudge: {
        ...MODEL_CHOICE.scriptAccuracyJudge,
        model: SERVICE_MODELS.standbyChecker.model,
        vendor: "mistral",
      },
    };
    expect(() => routeGatewayRequest(standby, { choice })).toThrow(GatewayRoutingError);
    expect(() => routeGatewayRequest(standby, { standbyCheckerEnabled: true })).toThrow(
      GatewayRoutingError,
    );
    const enabled = routeGatewayRequest(standby, { choice, standbyCheckerEnabled: true });
    expect(enabled.vendor).toBe("mistral");
    expect(enabled.batch).toBe(false);
    expect(enabled.providerOptions.gateway).toEqual({
      only: ["mistral"],
      zeroDataRetention: true,
    });
    expect(() =>
      routeGatewayRequest(
        makeRequest("scriptWriter", { model: SERVICE_MODELS.standbyChecker.model }),
        { standbyCheckerEnabled: true },
      ),
    ).toThrow(GatewayRoutingError);
  });

  it("supports Anthropic outage pairing: OpenAI writes and Mistral checks when standby is enabled", () => {
    const outageChoice: ModelChoiceTable = {
      ...MODEL_CHOICE,
      scriptWriter: {
        ...MODEL_CHOICE.scriptWriter,
        vendor: "openai",
        model: "openai/gpt-6.2-astra",
      },
      scriptAccuracyJudge: {
        ...MODEL_CHOICE.scriptAccuracyJudge,
        vendor: "mistral",
        model: SERVICE_MODELS.standbyChecker.model,
      },
      correctionChecker: {
        ...MODEL_CHOICE.correctionChecker,
        vendor: "mistral",
        model: SERVICE_MODELS.standbyChecker.model,
      },
    };
    const writer = routeGatewayRequest(
      makeRequest("scriptWriter", { model: "openai/gpt-6.2-astra" }),
      { choice: outageChoice, standbyCheckerEnabled: true },
    );
    const checker = routeGatewayRequest(
      makeRequest("scriptAccuracyJudge", { model: SERVICE_MODELS.standbyChecker.model }),
      { choice: outageChoice, standbyCheckerEnabled: true },
    );
    expect(writer.providerOptions.gateway).toEqual({ only: ["openai"] });
    expect(checker.providerOptions.gateway).toEqual({
      only: ["mistral"],
      zeroDataRetention: true,
    });
  });
});
