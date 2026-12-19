import type { AtomDeps, Metered } from "../atoms/deps.ts";
import type { AtomBrief, Objective } from "../atoms/library.ts";
import type { CostEvent } from "../cost/cost-event.ts";
import type { WebSearch } from "../model/stand-ins/search.ts";
import { searchTool } from "../tools/services.ts";
import type { Question } from "./agents.ts";
import { Fingerprints } from "./fingerprints.ts";
import type { PageReader } from "./page.ts";
import type { EvidenceKind } from "./records.ts";

export interface ResearchDeps extends AtomDeps {
  readonly search: WebSearch;
  readonly readPage: PageReader;
  readonly now?: () => Date;
}

interface StoredPassage {
  readonly heading: string | null;
  readonly text: string;
  readonly embedding: readonly number[];
}

export interface StoredPage {
  readonly link: string;
  readonly title: string | null;
  readonly tier: number;
  readonly publishedAt: string | null;
  readonly fetchedAt: string | null;
  readonly fingerprint: string;
  readonly passages: readonly StoredPassage[];
}

interface KeptPassage extends StoredPassage {
  readonly suspect: boolean;
}

export interface KeptSource {
  readonly link: string;
  readonly domain: string;
  readonly title: string | null;
  readonly tier: number;
  readonly publishedAt: string | null;
  readonly fetchedAt: string | null;
  readonly fingerprint: string;
  readonly passages: readonly KeptPassage[];
  readonly reused: boolean;
  readonly objectives: readonly string[];
  readonly evidenceKinds: readonly EvidenceKind[];
}

export interface DroppedPage {
  readonly link: string;
  readonly reason: string;
}

export type ObjectiveStatus = "enough" | "thin";

interface ObjectiveResearch {
  readonly objective: Objective;
  readonly status: ObjectiveStatus;
  readonly sources: readonly string[];
  readonly rounds: number;
}

export type ResearchInput = {
  readonly brief: AtomBrief;
  readonly questions?: readonly Question[];
  readonly verdicts: ReadonlyMap<string, number>;
  readonly search?: WebSearch;
  /** Our fork: settle every objective after this many search rounds (RESEARCH_MAX_ROUNDS). */
  readonly maxRounds?: number | undefined;
  /** Our fork: one progress line after each search round. */
  readonly onRound?: ((line: string) => void) | undefined;
} & (
  | { readonly known: (link: string) => Promise<StoredPage | null> }
  | { readonly knownPages: (links: readonly string[]) => Promise<ReadonlyMap<string, StoredPage>> }
);

export interface ResearchRun {
  readonly sources: readonly KeptSource[];
  readonly dropped: readonly DroppedPage[];
  readonly objectives: readonly ObjectiveResearch[];
  readonly fetched: readonly string[];
  readonly verdicts: ReadonlyMap<string, number>;
  readonly costs: readonly CostEvent[];
}

export type Taken =
  | { readonly kind: "kept"; readonly source: Omit<KeptSource, "objectives" | "evidenceKinds"> }
  | { readonly kind: "dropped"; readonly reason: string; readonly duplicateOf?: string };

export interface Session {
  readonly brief: AtomBrief;
  readonly metered: Metered;
  readonly search: WebSearch;
  readonly deps: ResearchDeps;
  readonly input: ResearchInput;
  readonly outcomes: Map<string, Taken>;
  readonly kinds: Map<string, Set<EvidenceKind>>;
  readonly kept: Map<string, Omit<KeptSource, "objectives" | "evidenceKinds">>;
  readonly fingerprints: Fingerprints;
  readonly verdicts: Map<string, number>;
  readonly fetched: string[];
  readonly now: () => Date;
}

export function createSession(input: ResearchInput, deps: ResearchDeps, metered: Metered): Session {
  return {
    brief: input.brief,
    metered,
    search:
      input.search ??
      searchTool(
        deps.layer,
        deps.search,
        (event) => {
          metered.costs.push(event);
        },
        {
          agent: "searcher",
          stage: "2",
        },
      ),
    deps,
    input,
    outcomes: new Map(),
    kinds: new Map(),
    kept: new Map(),
    fingerprints: new Fingerprints(),
    verdicts: new Map(input.verdicts),
    fetched: [],
    now: deps.now ?? (() => new Date()),
  };
}
