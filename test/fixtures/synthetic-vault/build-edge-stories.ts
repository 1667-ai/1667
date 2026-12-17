// Edge-case stories for the synthetic vault. Each case runs through the
// StoryService command a user action would reach, and the report records
// whether the product accepted it. Bulk structure that only sets the stage
// (a long spine, many siblings) goes through the story reducers instead.
//
// The small scale keeps every story and every boundary case, but runs the
// repeated filler steps as one change each and shrinks the largest shapes,
// so a test can build it in seconds.

import { createChapterBreak } from "../../../server/chapter-breaks.js";
import { sha256 } from "../../../server/story-format.js";
import { commitTake } from "../../../server/story-nodes.js";
import type { StoryService } from "../../../server/story-service.js";
import { putStoryTag } from "../../../server/story-tags.js";
import { MAX_FACTS, type Story, type TagStatus } from "../../../shared/types.js";
import { derivedId } from "./synthetic-ids.js";

export interface EdgeReport { story: string; case: string; ok: boolean; detail: string; ms: number }

export interface EdgeScale {
  /** Run repeated filler steps (tags, chapter breaks, Facts, short parts) as
   *  one change instead of one command each. */
  readonly batchRepeats: boolean;
  readonly giantPartSizes: readonly number[];
  /** Parts in the chapter storm; every seam but the last gets a break. */
  readonly chapterParts: number;
  /** Sibling takes in the tag storm; every one gets a tag. */
  readonly siblingTakes: number;
  readonly rootTakes: number;
  readonly spineParts: number;
  readonly factStates: number;
  readonly editedParts: number;
  readonly scratchStories: number;
}

export const FULL_EDGE_SCALE: EdgeScale = {
  batchRepeats: false, giantPartSizes: [400_000, 1_500_000, 4_000_000], chapterParts: 200,
  siblingTakes: 600, rootTakes: 200, spineParts: 6000, factStates: 33, editedParts: 20, scratchStories: 300
};

export const SMALL_EDGE_SCALE: EdgeScale = {
  batchRepeats: true, giantPartSizes: [100_000], chapterParts: 40,
  siblingTakes: 60, rootTakes: 20, spineParts: 80, factStates: 6, editedParts: 6, scratchStories: 6
};

const DRY_RUN = (echo: string, quoted: string) => `${echo} The page had gone quiet when the request arrived: "${quoted}". `
  + "No model is connected yet, so 1667 improvises in its place. Rain ticked against the window, "
  + "the lamp settled into its work, and somewhere past the margin a sentence that was not quite "
  + "finished began to pace. This is dry-run text; open Settings to connect a real model and the "
  + "story will continue in earnest from exactly this point.";

export async function buildEdgeStories(service: StoryService, pool: string[], scale: EdgeScale): Promise<EdgeReport[]> {
  const report: EdgeReport[] = [];
  const text = (index: number) => pool.length > 0 ? pool[index % pool.length]! : `Placeholder part ${index}.`;
  async function attempt<T>(story: string, name: string, action: () => Promise<T>, detail?: (value: T) => string): Promise<T | undefined> {
    const started = Date.now();
    try {
      const value = await action();
      report.push({ story, case: name, ok: true, detail: detail === undefined ? "" : detail(value), ms: Date.now() - started });
      return value;
    } catch (error) {
      report.push({ story, case: name, ok: false, detail: (error as Error).message.slice(0, 300), ms: Date.now() - started });
      return undefined;
    }
  }
  const story = async (slug: string, title: string) => {
    const id = derivedId("edge", slug);
    const payload = await attempt(slug, `create story titled ${JSON.stringify(title.slice(0, 40))}${title.length > 40 ? `… (${title.length} chars)` : ""}`,
      () => service.createStory(title, id), (value) => `stored title ${JSON.stringify(value.title.slice(0, 40))} (${value.title.length} chars)`);
    return payload === undefined ? null : id;
  };
  const part = (storyId: string, slug: string, key: string, parentId: string | null, value: string, extra: object = {}) =>
    attempt(slug, `part ${key}`, () => service.createNode(storyId, { parentId, text: value, ...extra }, derivedId(storyId, key)))
      .then((payload) => payload === undefined ? null : derivedId(storyId, key));
  const bulk = (storyId: string, build: (fresh: Story) => void) => service.stories.mutate(storyId, build);
  /** Steps from..to-1 of one repeated case: one command each, or one change. */
  const repeat = async (slug: string, storyId: string, label: string, from: number, to: number,
    command: (index: number) => Promise<unknown>, change: (fresh: Story, index: number) => void) => {
    if (!scale.batchRepeats) {
      for (let index = from; index < to; index += 1) await attempt(slug, `${label} ${index}`, () => command(index));
    } else if (to > from) {
      await attempt(slug, `${label} ${from}-${to - 1} in one change`, () => bulk(storyId, (fresh) => {
        for (let index = from; index < to; index += 1) change(fresh, index);
      }));
    }
  };
  const take = (storyId: string, key: string, parentKey: string | null, value: string, committedAt?: string) => ({
    parentId: parentKey === null ? null : derivedId(storyId, parentKey), appendTo: null, expectedTextHash: null,
    instruction: "", text: value, model: "claude-haiku-5-5", genId: derivedId(storyId, "gen", key),
    nodeId: derivedId(storyId, key), ...(committedAt === undefined ? {} : { committedAt })
  });

  // Titles.
  await story("empty", "Empty story");
  await story("title-blank", "");
  await story("title-max", `Long title ${"x".repeat(4096 - 11)}`);
  await story("title-over", "y".repeat(4097));
  await story("title-scripts", "🌧️ 雨の日 · يوم ممطر · Zoë ‮desrever‬ · 👩‍👩‍👧");
  await story("title-duplicate", "Lantern Market");
  await story("title-newline", "First line\nSecond line");
  await story("title-padded", "   padded title   ");
  await story("title-path", "../../etc/passwd");

  // One part.
  const one = await story("one-part", "One part");
  if (one !== null) await part(one, "one-part", "p0", null, "It began, and that was all.");

  // Giant parts and instructions.
  const giant = await story("giant", "Giant paste");
  if (giant !== null) {
    let joined = "";
    const largest = Math.max(...scale.giantPartSizes);
    for (let index = 0; joined.length < largest + 200_000; index += 1) joined += `${text(index)}\n\n`;
    let parent: string | null = null;
    for (const size of scale.giantPartSizes) {
      const key = size >= 1_000_000 ? `mb${String(size / 1_000_000).replace(".", "_")}` : `kb${size / 1_000}`;
      parent = (await part(giant, "giant", key, parent, joined.slice(0, size))) ?? parent;
    }
    await part(giant, "giant", "instruction100k", parent, "After the long paste.", { instruction: "Keep going. ".repeat(8_500) });
    await part(giant, "giant", "instruction-over-1mib", parent, "After the longer paste.", { instruction: "z".repeat(1024 * 1024 + 1) });
  }

  // Tiny and odd parts.
  const tiny = await story("tiny", "Tiny parts");
  if (tiny !== null) {
    let parent: string | null = null;
    const odd: [string, string][] = [["one-char", "a"], ["emoji", "🙂"], ["space", " "], ["newline", "\n"], ["empty", ""],
      ["tab", "\t"], ["ellipsis", "…"], ["nul", "a\u0000b"], ["lone-surrogate", "x\ud800y"], ["bom", "﻿Starts with a byte order mark."]];
    for (const [key, value] of odd) parent = (await part(tiny, "tiny", key, parent, value)) ?? parent;
    const word = (index: number) => ["Yes.", "No.", "Wait.", "Run!", "Why?"][index % 5]!;
    await repeat("tiny", tiny, "word", 0, 300, async (index) => {
      await service.createNode(tiny, { parentId: parent, text: word(index) }, derivedId(tiny, `word${index}`));
      parent = derivedId(tiny, `word${index}`);
    }, (fresh, index) => {
      commitTake(fresh, { ...take(tiny, `word${index}`, null, word(index)), parentId: parent, model: "human", genId: null });
      parent = derivedId(tiny, `word${index}`);
    });
  }

  // Markup and control characters in prose.
  const markup = await story("markup", "Markup soup");
  if (markup !== null) {
    let parent: string | null = null;
    const samples: [string, string][] = [
      ["markdown", "# Not a heading\n\n**Bold** and _soft_ words, a list:\n- one\n- two\n\n> a quote"],
      ["code-fence", "She typed:\n```js\nconsole.log(\"hello\");\n```\nand waited."],
      ["html", "<script>alert('x')</script><b>bold</b> &amp; <img src=x onerror=alert(1)>"],
      ["ansi", "\u001b[31mred text\u001b[0m and \u001b[1mbold\u001b[0m and a bell\u0007."],
      ["crlf", "Line one.\r\nLine two.\r\nLine three."],
      ["tabs", "Col A\tCol B\tCol C\n1\t2\t3"],
      ["zero-width", "Invisible​‌‍⁠joins and a soft­hyphen."],
      ["bidi", "Left to right ‮then reversed‬ then normal, ⁧isolated⁩."],
      ["zalgo", "Z͓͑͒a͔͕l͖͗g͙͘o text."],
      ["unbroken", "x".repeat(20_000)],
      ["url", `See https://example.com/${"segment/".repeat(1_500)}end`],
      ["rule", "=".repeat(5_000)],
      ["many-newlines", `Start${"\n".repeat(2_000)}End`],
      ["macros", "{{user}} looks at {{char}}. <START> [[wiki link]] {{random:a,b}}"],
      ["combining-nfd", "Zoë and Zoë should read the same."]
    ];
    for (const [key, value] of samples) parent = (await part(markup, "markup", key, parent, value)) ?? parent;
  }

  // Chapter storm: a break after every part, odd titles, move, remove and restore.
  const chapters = await story("chapters", "Chapter storm");
  if (chapters !== null) {
    await attempt("chapters", `${scale.chapterParts} parts`, () => bulk(chapters, (fresh) => {
      for (let index = 0; index < scale.chapterParts; index += 1) commitTake(fresh, take(chapters, `p${index}`, index === 0 ? null : `p${index - 1}`, text(index)));
    }));
    const titles = ["", "Chapter", "Chapter", "🜂🜄🜁🜃", `T${"t".repeat(4095)}`, "Line\nbreak"];
    const seam = (index: number) => derivedId(chapters, `p${index}`);
    const breakId = (index: number) => derivedId(chapters, "break", String(index));
    for (const [index, title] of titles.entries()) {
      await attempt("chapters", `break titled ${JSON.stringify(title.slice(0, 20))}`,
        () => service.createChapterBreak(chapters, seam(index), title, breakId(index)));
    }
    await repeat("chapters", chapters, "break", titles.length, scale.chapterParts - 1,
      (index) => service.createChapterBreak(chapters, seam(index), `Chapter ${index + 2}`, breakId(index)),
      (fresh, index) => { createChapterBreak(fresh, seam(index), `Chapter ${index + 2}`, breakId(index)); });
    await attempt("chapters", "second break on one seam", () => service.createChapterBreak(chapters, derivedId(chapters, "p10"), "Again"));
    await attempt("chapters", "move a break onto a used seam", () => service.moveChapterBreak(chapters, derivedId(chapters, "break", "20"), derivedId(chapters, "p21")));
    const removed = await attempt("chapters", "remove a break", () => service.deleteChapterBreak(chapters, derivedId(chapters, "break", "30")));
    if (removed !== undefined) await attempt("chapters", "restore the removed break", () => service.restoreChapterBreak(chapters, derivedId(chapters, "break", "30"), removed.removed));
  }

  // Tag storm: many sibling takes, every one a line end.
  const tags = await story("tags", "Tag storm");
  if (tags !== null) {
    await attempt("tags", `1 part with ${scale.siblingTakes} takes`, () => bulk(tags, (fresh) => {
      commitTake(fresh, take(tags, "root", null, text(1)));
      for (let index = 0; index < scale.siblingTakes; index += 1) commitTake(fresh, take(tags, `t${index}`, "root", text(index + 2)));
    }));
    const statuses: TagStatus[] = ["", "Canon", "Alt", "Draft", "Discarded", "Summary"];
    const names = ["ending", "🙂", "雨", "  padded  ", "a".repeat(80), "b".repeat(81), " ", "ending", "Ünïcödé", "x\ny"];
    const status = (index: number) => statuses[index % statuses.length]!;
    for (const [index, name] of names.entries()) {
      await attempt("tags", `tag named ${JSON.stringify(name.slice(0, 20))}`,
        () => service.putBookmark(tags, derivedId(tags, `t${index}`), name, status(index)));
    }
    await repeat("tags", tags, "tag", names.length, scale.siblingTakes,
      (index) => service.putBookmark(tags, derivedId(tags, `t${index}`), `Take ${index}`, status(index)),
      (fresh, index) => { putStoryTag(fresh, derivedId(tags, `t${index}`), `Take ${index}`, status(index)); });
    await attempt("tags", "tag a part that has children", () => service.putBookmark(tags, derivedId(tags, "root"), "middle", "Alt"));
  }

  // Fact storm: limits on count, keys, text, states and budget.
  const facts = await story("facts", "Fact storm");
  if (facts !== null) {
    await attempt("facts", "spine with 40 forks", () => bulk(facts, (fresh) => {
      for (let index = 0; index < 80; index += 1) commitTake(fresh, take(facts, `p${index}`, index === 0 ? null : `p${index - 1}`, text(index)));
      for (let fork = 0; fork < 40; fork += 1) commitTake(fresh, take(facts, `f${fork}`, `p${fork + 10}`, text(fork + 500)));
    }));
    const factId = (key: string) => derivedId(facts, "fact", key);
    const fact = (key: string, body: object) =>
      attempt("facts", `fact ${key}`, () => service.createFact(facts, { facts: [body] }, () => factId(key)));
    await fact("keys-32x64", { name: "Many keys", text: "Many keys.", keys: Array.from({ length: 32 }, (_, i) => `${String(i).padStart(2, "0")}${"k".repeat(62)}`) });
    await fact("keys-33", { name: "Too many keys", text: "x", keys: Array.from({ length: 33 }, (_, i) => `key${i}`) });
    await fact("key-65", { name: "Long key", text: "x", keys: ["k".repeat(65)] });
    await fact("regex-keys", { name: "Regex keys", text: "x", keys: ["/dr[ae]gon/i", "*", ".*", "(", "[", "\\b", "/(a+)+$/"] });
    await fact("common-keys", { name: "Common words", text: "Matches nearly every part.", keys: ["the", "a", "and"] });
    await fact("text-100k", { name: "Huge lore", text: "Lore. ".repeat(16_666) + "End", keys: ["lore"] });
    await fact("text-over", { name: "Too much lore", text: "y".repeat(100_001), keys: ["lore"] });
    await fact("name-4096", { name: "N".repeat(4096), text: "x", keys: ["name"] });
    await fact("tag-48", { name: "Tag 48", tag: "t".repeat(48), text: "x", keys: ["tag"] });
    await fact("tag-49", { name: "Tag 49", tag: "t".repeat(49), text: "x", keys: ["tag"] });
    await fact("secondary-and", { name: "Secondary and", text: "x", keys: ["Mira"], secondaryKeys: ["lamp"], secondaryMode: "and" });
    await fact("secondary-not", { name: "Secondary not", text: "x", keys: ["Mira"], secondaryKeys: ["bell"], secondaryMode: "not" });
    await fact("scan-20", { name: "Deep scan", text: "x", keys: ["deep"], scanDepth: 20 });
    await fact("scan-21", { name: "Too deep scan", text: "x", keys: ["deep"], scanDepth: 21 });
    await fact("recursion-on", { name: "Recursive", text: "Mentions Many keys.", keys: ["recursive"], recursion: "on" });
    await fact("budget-1", { name: "Tiny budget", text: "This fact is longer than one token.", keys: ["tiny"], budgetTokens: 1 });
    await fact("budget-over", { name: "Budget over", text: "x", keys: ["b"], budgetTokens: 100_001 });
    await fact("always-no-keys", { name: "Always on", text: "Always present.", activation: "always" });
    await fact("keyed-no-keys", { name: "Keyed without keys", text: "Never matches.", activation: "keyed", keys: [] });
    await fact("nfc", { name: "Zoë", text: "Composed name.", keys: ["Zoë"] });
    await fact("nfd", { name: "Zoë", text: "Decomposed name.", keys: ["Zoë"] });
    const filler = (index: number) => ({ name: `Filler ${index}`, text: `Filler fact ${index}.`, keys: [`filler${index}`] });
    if (scale.batchRepeats) {
      // createFact takes a list, so one command can fill the story to its Fact limit.
      const room = MAX_FACTS - report.filter((entry) => entry.story === "facts" && entry.case.startsWith("fact ") && entry.ok).length;
      await attempt("facts", `${room} filler facts in one command`, () => service.createFact(facts,
        { facts: Array.from({ length: room }, (_, index) => filler(index)) }, (index) => factId(`filler-${index}`)));
      await fact(`filler-${room}`, filler(room));
    } else {
      for (let index = 0; index < 120; index += 1) await fact(`filler-${index}`, filler(index));
    }
    for (let state = 0; state < scale.factStates; state += 1) {
      await attempt("facts", `state ${state} on Many keys`, () => service.createFactState(facts, factId("keys-32x64"),
        { ...(state === 5 ? { ends: true as const } : { text: `State ${state}.` }), anchorPartId: derivedId(facts, state < 32 ? `f${state}` : "p70") },
        derivedId(facts, "state", String(state))));
    }
    await attempt("facts", "story Facts budget 1,000,000", () => service.setFactsBudget(facts, 1_000_000));
    await attempt("facts", "story Facts budget 1,000,001", () => service.setFactsBudget(facts, 1_000_001));
  }

  // Dry-run text, as a user who never connected a model would have.
  const dry = await story("dry-run", "Dry run");
  if (dry !== null) {
    await attempt("dry-run", "60 dry-run parts", () => bulk(dry, (fresh) => {
      for (let index = 0; index < 60; index += 1) {
        commitTake(fresh, { ...take(dry, `p${index}`, index === 0 ? null : `p${index - 1}`, DRY_RUN(index === 0 ? "" : "…", "Continue the unfinished passage")), model: "dry-run" });
      }
    }));
  }

  // Root forest: many takes of the beginning.
  const forest = await story("roots", "Root forest");
  if (forest !== null) {
    await attempt("roots", `${scale.rootTakes} root takes with short lines`, () => bulk(forest, (fresh) => {
      for (let root = 0; root < scale.rootTakes; root += 1) {
        commitTake(fresh, take(forest, `r${root}`, null, text(root * 7)));
        for (let depth = 1; depth <= root % 3; depth += 1) {
          commitTake(fresh, take(forest, `r${root}.${depth}`, depth === 1 ? `r${root}` : `r${root}.${depth - 1}`, text(root * 7 + depth)));
        }
      }
    }));
  }

  // Deep spine: at full scale, one line longer than the line-copy limit.
  const spine = await story("spine", "Deep spine");
  if (spine !== null) {
    const last = scale.spineParts - 1;
    const step = (index: number) => derivedId(spine, `s${index}`);
    const length = scale.spineParts.toLocaleString("en-US");
    await attempt("spine", `${length}-part line`, () => bulk(spine, (fresh) => {
      for (let index = 0; index < scale.spineParts; index += 1) {
        commitTake(fresh, take(spine, `s${index}`, index === 0 ? null : `s${index - 1}`, `Step ${index}. ${text(index).split(/(?<=[.!?])\s/u)[0] ?? ""}`));
        if (index > 0 && index % 250 === 0) createChapterBreak(fresh, derivedId(spine, `s${index - 1}`), `Mile ${index / 250}`, derivedId(spine, "break", String(index)));
      }
    }));
    await attempt("spine", `load the ${length}-part story`, async () => {
      const started = Date.now();
      const payload = await service.loadStory(spine);
      return `${payload.path.length} parts on the line in ${Date.now() - started} ms`;
    }, (value) => value);
    // A paste copies the story line below the source part, at most 5,000 parts.
    if (scale.spineParts > 5_002) {
      await attempt("spine", "paste 5,001 parts", () => service.pasteStoryLine(spine, step(0),
        { sourceNodeId: step(last - 5_001), expectedLeafId: step(last) }));
    }
    await attempt("spine", "paste a 50-part line", () => service.pasteStoryLine(spine, step(10),
      { sourceNodeId: step(last - 50), expectedLeafId: step(last) }));
    await attempt("spine", `switch back to the ${length}-part line`, () => service.switchLine(spine, step(last)));
  }

  // Time travel: timestamps out of order, identical, far past and future.
  const time = await story("time", "Time travel");
  if (time !== null) {
    const stamps = ["1999-12-31T23:59:59.000Z", "2031-01-01T00:00:00.000Z", "2026-06-01T12:00:00.000Z", "2026-06-01T12:00:00.000Z", "1970-01-01T00:00:00.000Z"];
    await attempt("time", "parts with odd timestamps", () => bulk(time, (fresh) => {
      stamps.forEach((stamp, index) => commitTake(fresh, take(time, `p${index}`, index === 0 ? null : `p${index - 1}`, text(index + 900), stamp)));
    }));
  }

  // Story settings at their limits.
  const settings = await story("settings", "Settings at the limits");
  if (settings !== null) {
    await part(settings, "settings", "p0", null, text(3));
    await attempt("settings", "authors note depth 10, 4,000 chars", () => service.setAuthorsNote(settings, "Rain. ".repeat(666) + "Rain", 10));
    await attempt("settings", "authors note 4,001 chars", () => service.setAuthorsNote(settings, "r".repeat(4_001), 3));
    await attempt("settings", "authors note depth 11", () => service.setAuthorsNote(settings, "Too deep.", 11));
    await attempt("settings", "author brief 20k chars", () => service.setAuthorBrief(settings, "Write like the sea. ".repeat(1_000)));
    await attempt("settings", "phrase bias 100 entries", () => service.setPhraseBias(settings,
      Array.from({ length: 100 }, (_, index) => ({ phrase: `phrase ${index}`, weight: (index % 21) - 10 }))));
    await attempt("settings", "banned strings 200 entries", () => service.setBannedStrings(settings,
      Array.from({ length: 200 }, (_, index) => `banned ${index}`)));
  }

  // In-place human edits, then a deleted subtree.
  const edited = await story("edited", "Edited in place");
  if (edited !== null) {
    let parent: string | null = null;
    for (let index = 0; index < scale.editedParts; index += 1) parent = (await part(edited, "edited", `p${index}`, parent, text(index + 40))) ?? parent;
    for (let index = 0; index < scale.editedParts; index += 2) {
      const nodeId = derivedId(edited, `p${index}`);
      await attempt("edited", `edit p${index} in place`, () => service.editNode(edited, nodeId,
        { text: `${text(index + 40)} (The writer added this.)`, expectedTextHash: sha256(text(index + 40).trimEnd()) }));
    }
    const fork = await part(edited, "edited", "fork0", derivedId(edited, "p5"), text(77));
    if (fork !== null) {
      await part(edited, "edited", "fork1", fork, text(78));
      await attempt("edited", "delete a 2-part branch", () => service.deleteNode(edited, fork, 2));
    }
  }

  // A deleted story leaves its record behind.
  const deleted = await story("deleted", "Deleted story");
  if (deleted !== null) {
    await part(deleted, "deleted", "p0", null, text(5));
    await attempt("deleted", "delete the story", () => service.deleteStory(deleted));
  }

  // Markdown import.
  const markdown = `# Imported Notebook\n\n## Chapter One\n\n${text(11)}\n\n${text(12)}\n\n## Chapter Two\n\n${text(13)}\n\n***\n\n${text(14)}\n`;
  await attempt("markdown", "import a Markdown file", () => service.importMarkdownWithReport(markdown, { defaultTitle: "Imported notebook", storyId: derivedId("edge", "markdown") }),
    (value) => `${value.payload.nodes.length} parts`);

  // Many small stories in the library.
  for (let index = 0; index < scale.scratchStories; index += 1) {
    const id = derivedId("edge", "scratch", String(index));
    const ok = await attempt("scratch", `scratch story ${index}`, () => service.createStory(`Scratch ${String(index + 1).padStart(3, "0")}`, id));
    if (ok !== undefined && index % 3 !== 0) await attempt("scratch", `scratch part ${index}`, () => service.createNode(id, { parentId: null, text: text(index + 1000) }));
  }
  return report;
}
