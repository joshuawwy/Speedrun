import type { AgentId } from "./agents.ts";
import { vendorOf } from "./llm/pricing.ts";
import { type PriceVendor, VENDOR_MODEL_IDS } from "./llm/pricing-table.ts";
import type { Effort } from "./llm/writer.ts";

import { MODEL_VENDORS, type ModelVendor } from "./model/types.ts";

export { MODEL_VENDORS, type ModelVendor };

interface RefusedVendor {
  names: readonly string[];
  reason: string;
}

const REFUSED_MODEL_VENDORS: readonly RefusedVendor[] = [
  {
    names: ["google", "vertex", "gemini", "gemma"],
    reason:
      "Google's Gemini and Vertex terms forbid use in a service under-18s are likely to use, with no back-end exception",
  },
  {
    names: ["deepseek"],
    reason: "DeepSeek's own service stores data in China and may train on what it is sent",
  },
];

export const ANTHROPIC_ONLY = [
  "scoper",
  "freeResponseGrader",
  "editAgent",
  "ownerFactCheck",
] as const satisfies readonly (AgentId | ServiceId)[];

const ANTHROPIC_ONLY_REASON = "text a learner or an owner types goes only to Anthropic";

type RiskClass = "ruins" | "fewCalls" | "cheaperSafe";

interface ModelChoice {
  effort?: Effort;
  vendor: ModelVendor;
  model: string;
  riskClass: RiskClass;
  batchable: boolean;
  bakeOffId: string | null;
  changedOn: string;
}

export type ModelChoiceTable = Readonly<Record<AgentId, ModelChoice>>;

export type ModelFor = (agent: AgentId) => string;

const OPUS = "anthropic/claude-opus-5.5";
const ASTRA = "openai/gpt-6.2-astra";

export const GRADER_REFERENCE_MODEL = OPUS;
const SET_ON = "2026-12-03";

function writer(
  riskClass: RiskClass,
  batchable: boolean,
  model: string = OPUS,
  bakeOffId: string | null = null,
): ModelChoice {
  return { vendor: "anthropic", model, riskClass, batchable, bakeOffId, changedOn: SET_ON };
}

function checker(riskClass: RiskClass, batchable: boolean): ModelChoice {
  return {
    vendor: "openai",
    model: ASTRA,
    riskClass,
    batchable,
    bakeOffId: null,
    changedOn: SET_ON,
  };
}

export const MODEL_CHOICE: ModelChoiceTable = {
  classifier: writer("cheaperSafe", false, OPUS, "round-one-classifier"),
  scoper: writer("cheaperSafe", false, OPUS, "round-one-scoper"),
  outliner: writer("cheaperSafe", false, OPUS, "round-one-outliner"),
  researchPlanner: writer("fewCalls", false),
  searcher: writer("cheaperSafe", false, OPUS, "round-one-searcher"),
  sourceGrader: writer("cheaperSafe", true, OPUS, "round-one-sourceGrader"),
  pageTranscriber: writer("fewCalls", false),
  pageVerifier: checker("ruins", false),
  sealedSetWriter: checker("fewCalls", false),
  topicMapper: writer("ruins", true),
  atomExtractor: writer("ruins", true),
  atomJudge: checker("ruins", true),
  kitBuilder: writer("cheaperSafe", true, OPUS, "round-one-kitBuilder"),
  coverageExaminer: checker("ruins", true),
  organizer: writer("fewCalls", false),
  coherenceReviewer: checker("fewCalls", false),
  scriptWriter: {
    ...writer("cheaperSafe", false, OPUS, "round-one-scriptWriter"),
    effort: "medium",
  },
  scriptAccuracyJudge: checker("ruins", false),
  scriptJudge: writer("cheaperSafe", false, OPUS, "round-one-scriptJudge"),
  surgicalEditor: writer("cheaperSafe", false, OPUS, "round-one-surgicalEditor"),
  imageChecker: writer("fewCalls", true, OPUS),
  questionWriter: writer("cheaperSafe", true, OPUS, "round-one-questionWriter"),
  questionSolver: checker("ruins", true),
  freeResponseGrader: writer("cheaperSafe", false, OPUS, "round-one-freeResponseGrader"),
  editAgent: writer("cheaperSafe", false, OPUS, "round-one-editAgent"),
  marketplacePolicyJudge: checker("fewCalls", false),
  correctionChecker: checker("fewCalls", false),
};

export type ServiceId =
  | "embeddings"
  | "images"
  | "narrationCheck"
  | "ownerFactCheck"
  | "search"
  | "standbyChecker"
  | "standInChecker";

interface ServiceModel {
  vendor: PriceVendor;
  model: string;
}

export type ServiceModels = Readonly<Record<ServiceId, ServiceModel>>;

export const SERVICE_MODELS: ServiceModels = {
  embeddings: { vendor: "openai", model: "openai/text-embedding-3-small" },
  images: { vendor: "openai", model: "openai/gpt-image-2" },
  narrationCheck: { vendor: "openai", model: "openai/whisper-1" },
  ownerFactCheck: { vendor: "anthropic", model: OPUS },
  search: { vendor: "exa", model: "exa/search" },
  standbyChecker: { vendor: "mistral", model: "mistral/mistral-large-3" },
  standInChecker: { vendor: "anthropic", model: OPUS },
};

export interface Check {
  made: AgentId | ServiceId;
  checkedBy: AgentId;
}

export const CHECKS: readonly Check[] = [
  { made: "pageTranscriber", checkedBy: "pageVerifier" },
  { made: "searcher", checkedBy: "sealedSetWriter" },
  { made: "atomExtractor", checkedBy: "atomJudge" },
  { made: "atomExtractor", checkedBy: "coverageExaminer" },
  { made: "organizer", checkedBy: "coherenceReviewer" },
  { made: "scriptWriter", checkedBy: "scriptAccuracyJudge" },
  { made: "surgicalEditor", checkedBy: "scriptAccuracyJudge" },
  { made: "images", checkedBy: "imageChecker" },
  { made: "questionWriter", checkedBy: "questionSolver" },
  { made: "scriptWriter", checkedBy: "correctionChecker" },
];

function isService(made: AgentId | ServiceId): made is ServiceId {
  return made in SERVICE_MODELS;
}

export function vendorOfMaker(
  made: AgentId | ServiceId,
  choice: ModelChoiceTable,
  services: ServiceModels = SERVICE_MODELS,
): PriceVendor {
  return isService(made) ? services[made].vendor : choice[made].vendor;
}

export function checksBySameCompany(choice: ModelChoiceTable): Check[] {
  return CHECKS.filter(
    (check) => vendorOfMaker(check.made, choice) === choice[check.checkedBy].vendor,
  );
}

function refusedVendorOf(model: string): string | null {
  const words = model.toLowerCase().split(/[/-]/);
  const refused = REFUSED_MODEL_VENDORS.find(({ names }) =>
    names.some((name) => words.includes(name)),
  );
  return refused ? refused.reason : null;
}

function rowProblem(who: string, row: ServiceModel): string | null {
  const refused = refusedVendorOf(row.model);
  if (refused !== null) return `${who} runs ${row.model}: ${refused}`;
  const slash = row.model.indexOf("/");
  const named = slash < 0 ? null : row.model.slice(0, slash);
  const listed = vendorOf(row.model);
  if ((named === null || named === row.vendor) && (listed === null || listed === row.vendor)) {
    return null;
  }
  return `${who} runs ${row.model}, which is not ${row.vendor}'s; the allowed model companies are ${MODEL_VENDORS.join(", ")}`;
}

export function vendorProblems(
  choice: ModelChoiceTable,
  services: ServiceModels = SERVICE_MODELS,
): string[] {
  const rows = [...Object.entries(choice), ...Object.entries(services)];
  const notAnthropic = ANTHROPIC_ONLY.map((who) => [who, vendorOfMaker(who, choice, services)])
    .filter(([, vendor]) => vendor !== "anthropic")
    .map(([who, vendor]) => `${who} is on ${vendor}: ${ANTHROPIC_ONLY_REASON}`);
  return [...rows.flatMap(([who, row]) => rowProblem(who, row) ?? []), ...notAnthropic];
}

export function modelChoiceFrom(choice: ModelChoiceTable): ModelFor {
  const refused = vendorProblems(choice);
  if (refused.length > 0) {
    throw new Error(
      `modelChoiceFrom: a model is on a vendor it may not use: ${refused.join("; ")}`,
    );
  }
  const broken = checksBySameCompany(choice);
  if (broken.length > 0) {
    const pairs = broken.map((check) => `${check.made} checked by ${check.checkedBy}`).join(", ");
    throw new Error(`modelChoiceFrom: a checker is the same company as its writer: ${pairs}`);
  }
  return (agent) => choice[agent].model;
}

export function vendorModelId(gatewayId: string): string {
  const entry = Object.entries(VENDOR_MODEL_IDS).find(([, id]) => id === gatewayId);
  if (entry === undefined) {
    throw new Error(`vendorModelId: ${gatewayId} has no vendor id in the price table`);
  }
  return entry[0];
}
