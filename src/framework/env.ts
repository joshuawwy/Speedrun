import { z } from "zod";

const optional = z.string().min(1).optional();
const schema = z.object({
  APP_ENV: z.enum(["local", "test", "preview", "staging", "production"]).default("local"),
  NODE_ENV: optional,
  MODEL_DRIVER: z.enum(["recorded", "gateway", "subscription-dev"]).default("recorded"),
  MODEL_RECORDING: optional,
  FAKE_PROVIDER_PROFILE: z.literal("content").optional(),
  AI_GATEWAY_API_KEY: optional,
  AI_GATEWAY_BASE_URL: z.url().optional(),
  SUBSCRIPTION_DEV_COMMAND: z.string().min(1).default("claude"),
  SUBSCRIPTION_DEV_CONCURRENCY: z.coerce.number().int().positive().default(2),
  SUBSCRIPTION_DEV_TIMEOUT_MS: z.coerce.number().int().positive().default(600_000),
  SUBSCRIPTION_DEV_CHECKER_MODEL: optional,
  RESEARCH_MAX_ROUNDS: z.coerce.number().int().positive().optional(),
  RECORDINGS_FROM: optional,
  SOLUTION_CHECK_CONCURRENCY: z.coerce.number().int().positive().default(1),
  SOLUTION_CHECK_CGROUP: optional,
  CARTESIA_API_KEY: optional,
  CARTESIA_MODEL: optional,
  CARTESIA_EMOTION: optional,
  FFMPEG_PATH: optional,
});

export type Env = z.infer<typeof schema>;
export const env = schema.parse(process.env);

export function need<K extends keyof Env>(settings: Env, key: K): NonNullable<Env[K]> {
  const value = settings[key];
  if (value == null) throw new Error(`Missing ${key}`);
  return value;
}

export const CLAUDE_HOST_NAMES = [
  "HOME",
  "PATH",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "LANG",
  "CLAUDE_CONFIG_DIR",
] as const;

export type ClaudeHost = Readonly<Partial<Record<(typeof CLAUDE_HOST_NAMES)[number], string>>>;

export function claudeHostFrom(source: NodeJS.ProcessEnv): ClaudeHost {
  return Object.fromEntries(CLAUDE_HOST_NAMES.map((name) => [name, source[name]]));
}

export const claudeHost: ClaudeHost = claudeHostFrom(process.env);
export function childProcessEnv(extra: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  return { NODE_ENV: env.NODE_ENV, PATH: process.env.PATH, HOME: process.env.HOME, ...extra };
}
