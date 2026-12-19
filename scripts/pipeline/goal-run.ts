import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { claudeHost, env } from "../../src/framework/env.ts";
import { safeFetch } from "../../src/framework/safe-fetch.ts";
import { type AtomDeps, atomDeps, meter } from "../../src/pipeline/atoms/deps.ts";
import { runAtomMap } from "../../src/pipeline/atoms/map.ts";
import type { CostEvent } from "../../src/pipeline/cost/cost-event.ts";
import type { PrerequisiteMode } from "../../src/pipeline/goal/depth/prerequisites.ts";
import { courseFromGoal, type GoalStages } from "../../src/pipeline/goal/goal.ts";
import { captureAnswers } from "../../src/pipeline/model/capture.ts";
import {
  captureEmbeddings,
  parseEmbeddingRecording,
  savedEmbeddingsFirst,
  serializeEmbeddingRecording,
} from "../../src/pipeline/model/embeddings-recording.ts";
import { serializeRecording } from "../../src/pipeline/model/recording-file.ts";
import type { WebSearch } from "../../src/pipeline/model/stand-ins/search.ts";
import type { ModelRequest, ModelRunner } from "../../src/pipeline/model/types.ts";
import { MODEL_CHOICE, modelChoiceFrom, SERVICE_MODELS } from "../../src/pipeline/models.ts";
import { organizeCourse } from "../../src/pipeline/organize/organize.ts";
import { claudeWebSearch } from "../../src/pipeline/research/claude-search.ts";
import {
  patient,
  savedFirst,
  savedModelAnswers,
  savedPagesFirst,
  savedSearchFirst,
  savedWeb,
  standInWhenLimited,
} from "../../src/pipeline/research/fixtures/capture-cache.ts";
import { captureWeb, serializeWebRecording } from "../../src/pipeline/research/fixtures/web.ts";
import { gatewayWebSearch } from "../../src/pipeline/research/gateway-search.ts";
import { type ResearchDeps, researchCourse } from "../../src/pipeline/research/loop.ts";
import { safeFetchReader } from "../../src/pipeline/research/page.ts";
import { writeFileAtomic } from "../../src/pipeline/run/json-file.ts";
import type { ChosenDriver } from "../../src/pipeline/run/wiring.ts";
import { scopeWithoutPerson } from "../../src/pipeline/scoping/scope.ts";
import { type MeteredEmbedder, searchTool } from "../../src/pipeline/tools/services.ts";
import {
  chooseModelDriver,
  type ModelSettings,
  modelSettingsFrom,
} from "../../src/server/providers/model-source.ts";
import { prerequisitePolicy } from "./prerequisites.ts";

const GOAL_USAGE = 'pnpm run pipeline --goal "<what to learn>" --out <folder>';

type Log = (line: string) => void;

function liveRunner(chosen: ChosenDriver): ModelRunner {
  if (chosen.driver === "gateway") return chosen.runner;
  if (chosen.driver !== "subscription-dev") {
    return async (request) => {
      throw new Error(`goal run: no saved answer for ${request.label} and no live driver`);
    };
  }
  const standIn = SERVICE_MODELS.standInChecker.model;
  return patient(
    standInWhenLimited(chosen.runner, (request: ModelRequest) =>
      chosen.runner({ ...request, model: standIn }),
    ),
  );
}

function parseGoalArgs(argv: readonly string[], cwd: string) {
  const {
    values: { goal, out, prerequisites },
  } = parseArgs({
    args: [...argv],
    options: {
      goal: { type: "string" },
      out: { type: "string" },
      live: { type: "boolean" },
      prerequisites: { type: "string" },
    },
  });
  if (!goal || !out) throw new Error(`usage: ${GOAL_USAGE}`);
  const folder = resolve(cwd, out);
  const replay = env.MODEL_RECORDING ? dirname(resolve(cwd, env.MODEL_RECORDING)) : folder;
  const policy = prerequisitePolicy(
    prerequisites,
    env.MODEL_DRIVER === "recorded" ? replay : undefined,
  );
  return { goal, out: folder, policy };
}

function liveSearch(chosen: ChosenDriver, settings: ModelSettings, models: AtomDeps): WebSearch {
  const searcher = modelChoiceFrom(MODEL_CHOICE)("searcher");
  if (chosen.driver === "gateway") return gatewayWebSearch(models.layer, models.runner, searcher);
  if (chosen.driver !== "subscription-dev") return async () => [];
  return patient(
    standInWhenLimited(
      claudeWebSearch(settings.subscriptionDev, searcher),
      claudeWebSearch(settings.subscriptionDev, SERVICE_MODELS.standInChecker.model),
    ),
  );
}

function liveEmbedder(
  chosen: ChosenDriver,
  path: string,
  models: AtomDeps,
  onReplay: () => void,
): MeteredEmbedder {
  if (!existsSync(path)) return models.embedder;
  const saved = parseEmbeddingRecording(readFileSync(path, "utf8"));
  return savedEmbeddingsFirst(
    saved,
    chosen.driver === "gateway" ? models.embedder : null,
    onReplay,
  );
}

function savedAnswersAreReal(labelPath: string): boolean {
  if (!existsSync(labelPath)) return false;
  try {
    const saved: unknown = JSON.parse(readFileSync(labelPath, "utf8"));
    return (
      typeof saved === "object" && saved !== null && "standIn" in saved && saved.standIn === false
    );
  } catch {
    return false;
  }
}

export interface ReplayCount {
  readonly replayed: number;
  readonly savedAnswersReal: boolean;
}

function recordingLabel(goal: string, settings: ModelSettings, replays: ReplayCount, at: Date) {
  const realGateway = settings.driver === "gateway" && settings.gatewayBaseUrl === undefined;
  const mixed = replays.replayed > 0 && !replays.savedAnswersReal;
  const why = !realGateway
    ? "Stand-in: not answered by the real gateway, so it proves wiring only, never quality."
    : mixed
      ? `Stand-in: ${replays.replayed} calls replayed answers saved by an earlier run that was not the real gateway, so it proves wiring only, never quality.`
      : "Answered by Vercel AI Gateway with a real key.";
  return {
    format: "goal-recording-v1",
    goal,
    driver: settings.content ? "content" : settings.driver,
    standIn: !realGateway || mixed,
    why,
    replayed: replays.replayed,
    recordedAt: at.toISOString(),
  };
}

export function goalDeps(out: string, goal: string, log: Log, prerequisites?: PrerequisiteMode) {
  const modelPath = join(out, "model.recording.json");
  const webPath = join(out, "web.recording.json");
  const embeddingsPath = join(out, "embeddings.recording.json");
  const labelPath = join(out, "recording.json");
  // Our fork: RECORDINGS_FROM=<an earlier run's recordings dir> replays its model answers, searches, pages and
  // embeddings first, so a run that stopped late (e.g. at the atom limit) resumes without repeating its research.
  const from = env.RECORDINGS_FROM ?? out;
  const savedAnswersReal = savedAnswersAreReal(join(from, "recording.json"));
  let replayed = 0;
  const onReplay = () => {
    replayed += 1;
  };
  const settings = modelSettingsFrom(env, claudeHost, undefined);
  const chosen = chooseModelDriver(settings)();
  const capture = captureAnswers(
    savedFirst(savedModelAnswers(join(from, "model.recording.json")), liveRunner(chosen), onReplay),
  );
  const models = atomDeps(
    { ...chosen, runner: capture.runner },
    { alert: (alert) => log(`provider ${alert.kind}: ${alert.key}: ${alert.reason}`) },
  );
  const embeddings = captureEmbeddings(
    liveEmbedder(chosen, join(from, "embeddings.recording.json"), models, onReplay),
  );
  const savedPages = savedWeb(join(from, "web.recording.json"));
  const web = captureWeb(
    savedSearchFirst(savedPages, liveSearch(chosen, settings, models), onReplay),
    savedPagesFirst(savedPages, safeFetchReader(safeFetch)),
  );
  const deps = {
    ...models,
    embedder: embeddings.embedder,
    search: web.search,
    readPage: web.readPage,
  };
  const save = () => {
    writeFileAtomic(modelPath, serializeRecording(capture.recording()));
    writeFileAtomic(webPath, serializeWebRecording(web.recording()));
    writeFileAtomic(embeddingsPath, serializeEmbeddingRecording(embeddings.recording()));
    if (chosen.driver !== "recorded") {
      const label = recordingLabel(goal, settings, { replayed, savedAnswersReal }, new Date());
      writeFileAtomic(labelPath, `${JSON.stringify({ ...label, prerequisites }, null, 2)}\n`);
    }
  };
  return { deps, save, driver: { ...chosen, runner: capture.runner }, webRecording: web.recording };
}

export function goalStages(deps: ResearchDeps): GoalStages {
  return {
    scope: (text) => {
      const metered = meter(deps);
      const record = (event: CostEvent) => {
        metered.costs.push(event);
      };
      const search = searchTool(deps.layer, deps.search, record, {
        agent: "searcher",
        stage: "1",
      });
      return scopeWithoutPerson(text, { meter: metered, search });
    },
    research: (brief) =>
      researchCourse(
        {
          brief,
          known: async () => null,
          verdicts: new Map(),
          maxRounds: env.RESEARCH_MAX_ROUNDS,
          onRound: (line) => process.stderr.write(`${line}\n`),
        },
        deps,
      ),
    atomMap: (brief, library) => runAtomMap({ brief, library, sealed: [] }, deps),
    organize: (input) => organizeCourse(input, meter(deps)),
  };
}

export async function runGoal(argv: readonly string[], cwd: string, log: Log): Promise<number> {
  const { goal, out, policy } = parseGoalArgs(argv, cwd);
  if (!existsSync(out)) mkdirSync(out, { recursive: true });
  const { deps, save } = goalDeps(out, goal, log, policy);
  const writeText = (name: string, text: string) => writeFileAtomic(join(out, name), text);
  try {
    const organized = await courseFromGoal(
      goal,
      goalStages(deps),
      {
        write: (name, value) => writeText(name, `${JSON.stringify(value, null, 2)}\n`),
        writeText,
        log,
      },
      policy === "teach" ? meter(deps) : undefined,
    );
    return organized === null ? 1 : 0;
  } finally {
    save();
  }
}
