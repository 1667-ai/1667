// One bounded, cached, cost-counted path to Claude Haiku 5.5 for the corpus
// generator. Every answer is stored by request hash, so a rerun pays only for
// requests that never completed.

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export const MODEL = "claude-haiku-5-5";
const INPUT_PRICE_PER_TOKEN = 0.10 / 1e6;
const OUTPUT_PRICE_PER_TOKEN = 0.50 / 1e6;

const SYSTEM = [
  "You write prose for a synthetic test corpus of branching interactive fiction.",
  "Return only the JSON that the request asks for.",
  "Story parts are plain prose: no headings, no part numbers, no labels, no commentary about the task.",
  "Each part continues directly from the part before it, as if a co-writer pressed continue.",
  "Use the names in the story bible consistently."
].join(" ");

export class RequestFailure extends Error {}

export class Llm {
  constructor({ cacheDir, concurrency, offline, log }) {
    this.cacheDir = cacheDir;
    this.offline = offline;
    this.log = log;
    this.client = offline ? null : new Anthropic({ maxRetries: 8, timeout: 600_000 });
    this.slots = concurrency;
    this.waiters = [];
    this.stats = { requests: 0, cached: 0, failed: 0, inputTokens: 0, outputTokens: 0 };
  }

  async acquire() {
    if (this.slots > 0) { this.slots -= 1; return; }
    await new Promise((resolve) => this.waiters.push(resolve));
  }

  release() {
    const next = this.waiters.shift();
    if (next) next(); else this.slots += 1;
  }

  costUsd() {
    return this.stats.inputTokens * INPUT_PRICE_PER_TOKEN + this.stats.outputTokens * OUTPUT_PRICE_PER_TOKEN;
  }

  /** Ask once. `fake` supplies offline output of the same shape. */
  async ask(kind, prompt, schema, fake, { maxTokens = 16_000 } = {}) {
    const key = createHash("sha256")
      .update(JSON.stringify({ v: 1, model: MODEL, offline: this.offline, kind, prompt }))
      .digest("hex");
    const file = path.join(this.cacheDir, key.slice(0, 2), `${key}.json`);
    try {
      const cached = JSON.parse(await readFile(file, "utf8"));
      this.stats.cached += 1;
      return cached;
    } catch {
      // Not cached yet.
    }
    const output = this.offline ? fake() : await this.request(kind, prompt, schema, maxTokens);
    await mkdir(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(output));
    await rename(temporary, file);
    return output;
  }

  async request(kind, prompt, schema, maxTokens) {
    await this.acquire();
    try {
      this.stats.requests += 1;
      let response;
      try {
        response = await this.client.messages.parse({
          model: MODEL,
          max_tokens: maxTokens,
          system: SYSTEM,
          output_config: { effort: "low", format: zodOutputFormat(schema) },
          messages: [{ role: "user", content: prompt }]
        });
      } catch (error) {
        this.stats.failed += 1;
        if (error instanceof Anthropic.APIError) {
          throw new RequestFailure(`${kind}: API ${error.status ?? "?"} ${error.message}`);
        }
        throw new RequestFailure(`${kind}: ${error instanceof Error ? error.message : String(error)}`);
      }
      this.stats.inputTokens += response.usage.input_tokens
        + (response.usage.cache_creation_input_tokens ?? 0)
        + (response.usage.cache_read_input_tokens ?? 0);
      this.stats.outputTokens += response.usage.output_tokens;
      if (response.stop_reason === "refusal") {
        this.stats.failed += 1;
        throw new RequestFailure(`${kind}: refusal (${response.stop_details?.category ?? "no category"})`);
      }
      if (response.stop_reason === "max_tokens") {
        this.stats.failed += 1;
        throw new RequestFailure(`${kind}: output reached max_tokens`);
      }
      if (response.parsed_output === null || response.parsed_output === undefined) {
        this.stats.failed += 1;
        throw new RequestFailure(`${kind}: no parsed output`);
      }
      return response.parsed_output;
    } finally {
      this.release();
    }
  }
}
