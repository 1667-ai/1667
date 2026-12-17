// Request shapes and prompts for each kind of corpus text. Each ask* function
// also defines the offline placeholder of the same shape.

import { z } from "zod";
import { fakeProse, pick, seededRandom, tail } from "./text-utils.mjs";

const Bible = z.object({
  premise: z.string(),
  style: z.string(),
  characters: z.array(z.object({ name: z.string(), role: z.string(), detail: z.string() })),
  places: z.array(z.object({ name: z.string(), detail: z.string() })),
  objects: z.array(z.object({ name: z.string(), detail: z.string() })),
  facts: z.array(z.object({ name: z.string(), tag: z.string(), keys: z.array(z.string()), text: z.string() }))
});
const Chapters = z.object({ chapters: z.array(z.object({ title: z.string(), summary: z.string() })) });
const Parts = z.object({ parts: z.array(z.string()) });
const Fork = z.object({
  instruction: z.string(),
  label: z.string(),
  stateChange: z.object({ factName: z.string(), text: z.string() }),
  parts: z.array(z.string())
});
const Alternatives = z.object({ items: z.array(z.object({ takes: z.array(z.string()) })) });
const Directions = z.object({ directions: z.array(z.string()) });
const Choices = z.object({ choices: z.array(z.object({ instruction: z.string(), text: z.string() })) });
const Turns = z.object({
  turns: z.array(z.object({ speaker: z.enum(["user", "char"]), text: z.string() }))
});

const language = (spec) => (spec.language ? `Write all prose in ${spec.language}.` : "Write in English.");
const partLength = (spec) => spec.partLength ?? "Each part is 40 to 160 words; vary the lengths a lot.";
const fakeRandom = (prompt) => seededRandom(prompt);

export function bibleText(bible) {
  const list = (items) => items.map((item) => `${item.name} (${item.role ?? item.detail})`).join("; ");
  return [
    `Premise: ${bible.premise}`,
    `Style: ${bible.style}`,
    `Characters: ${list(bible.characters)}`,
    `Places: ${list(bible.places)}`,
    `Objects: ${list(bible.objects)}`
  ].join("\n");
}

export async function askBible(llm, spec) {
  const prompt = `Create a story bible for this story.
Title: "${spec.title}"
Kind: ${spec.genre}
${language(spec)} Names can fit the story's language and setting.
Give a premise of 3 sentences, a style note of 1 sentence, 6 to 10 characters, 4 to 8 places, 3 to 6 important objects, and ${spec.facts} lorebook facts. Each fact has a name, a tag (Character, Place, Object, Lore or Faction), 1 to 5 trigger keys (names or words that appear in the prose when the fact matters), and a text of 1 to 3 sentences.`;
  return await llm.ask("bible", prompt, Bible, () => {
    const random = fakeRandom(prompt);
    const names = ["Mira", "Teo", "Cass", "Rook", "Ilse", "Bram", "Juno", "Sefa"];
    return {
      premise: fakeProse(random, 30), style: fakeProse(random, 12),
      characters: names.map((name) => ({ name, role: "person", detail: fakeProse(random, 8) })),
      places: ["Quay", "Archive", "Tower", "Mill"].map((name) => ({ name, detail: fakeProse(random, 8) })),
      objects: ["Lamp", "Ledger", "Bell"].map((name) => ({ name, detail: fakeProse(random, 8) })),
      facts: Array.from({ length: spec.facts }, (_, index) => ({
        name: `${pick(random, names)} ${index}`, tag: pick(random, ["Character", "Place", "Lore"]),
        keys: [pick(random, names), `key${index}`], text: fakeProse(random, 20)
      }))
    };
  });
}

/** Outline `count` chapters, 25 at a time, each batch seeing the last ones. */
export async function askChapters(llm, spec, bible, count) {
  const chapters = [];
  for (let start = 0; start < count; start += 25) {
    const end = Math.min(count, start + 25);
    const recent = chapters.slice(-3).map((chapter, index) =>
      `Chapter ${chapters.length - Math.min(3, chapters.length) + index + 1}: ${chapter.title} — ${chapter.summary}`);
    const prompt = `${bibleText(bible)}

The story has ${count} chapters in all. ${recent.length > 0 ? `The outline so far ends with:\n${recent.join("\n")}` : "No chapters are outlined yet."}
Outline chapters ${start + 1} to ${end}. Give each a title of 2 to 6 words and a summary of 1 or 2 sentences.${end === count ? " The last chapter ends the story." : ""} ${language(spec)}`;
    const batch = await llm.ask("chapters", prompt, Chapters, () => {
      const random = fakeRandom(prompt);
      return { chapters: Array.from({ length: end - start }, (_, index) => ({
        title: `Chapter ${start + index + 1}`, summary: fakeProse(random, 20)
      })) };
    });
    chapters.push(...batch.chapters.slice(0, end - start));
    while (chapters.length < end) chapters.push({ title: `Part ${chapters.length + 1}`, summary: "" });
  }
  return chapters;
}

export async function askChapterParts(llm, spec, bibleValue, chapters, index, count, previousText) {
  const chapter = chapters[index];
  const previous = index > 0 ? chapters[index - 1].summary : "none: this chapter opens the story";
  const next = index + 1 < chapters.length ? chapters[index + 1].summary : "none: this chapter ends the story";
  const prompt = `${bibleValue}

Chapter ${index + 1} of ${chapters.length}: "${chapter.title}" — ${chapter.summary}
Previous chapter: ${previous}
Next chapter: ${next}
${previousText === null ? "" : `The chapter so far ends with this part:\n${tail(previousText, 700)}\n`}
Write ${previousText === null ? "this chapter" : "the rest of this chapter"} as exactly ${count} consecutive story parts. ${partLength(spec)} ${language(spec)}`;
  const result = await llm.ask("chapter", prompt, Parts, () => {
    const random = fakeRandom(prompt);
    return { parts: Array.from({ length: count }, () => fakeProse(random)) };
  });
  return result.parts.filter((part) => part.trim().length > 0);
}

export async function askFork(llm, spec, bibleValue, chapterSummary, context, hint, length, factNames) {
  const prompt = `${bibleValue}

Current chapter: ${chapterSummary}
The story so far ends with these parts:
${context.map((text) => `<part>${tail(text, 700)}</part>`).join("\n")}

The writer branches the story right here. Direction: ${hint}.
Give:
- instruction: what the writer typed to steer the model, one sentence, like a note to a co-writer;
- label: a short name for this branch, 3 to 6 words;
- stateChange: if this branch changes one lorebook fact (a death, a new allegiance, a moved object), its factName (one of: ${factNames.join(", ") || "none"}) and the new state in one sentence; otherwise two empty strings;
- parts: exactly ${length} consecutive story parts that continue from the last part above in the new direction. ${partLength(spec)}
${language(spec)}`;
  return await llm.ask("fork", prompt, Fork, () => {
    const random = fakeRandom(prompt);
    return {
      instruction: `Take it this way: ${hint}`, label: `Branch ${hint.slice(0, 20)}`,
      stateChange: random() < 0.3 && factNames.length > 0
        ? { factName: pick(random, factNames), text: fakeProse(random, 12) }
        : { factName: "", text: "" },
      parts: Array.from({ length }, () => fakeProse(random))
    };
  });
}

/** Alternative takes for several originals at once. */
export async function askAlternatives(llm, spec, bibleValue, items, count, mode, angles = []) {
  const how = mode === "reroll"
    ? "Each take is what the same model would write on another try with the same prompt: the same story beat and a similar length, but different wording and small different details."
    : "Each take tells the same story beat in a clearly different way: different wording, different small choices, a different length.";
  const prompt = `${bibleValue}

For each item below, write ${count} alternative takes of its ORIGINAL part. Each take must follow its CONTEXT naturally. ${how}${angles.length > 0 ? `\nGive the takes these angles, one each, in order: ${angles.join("; ")}.` : ""}
${language(spec)}

${items.map((item, index) => `[${index + 1}]\nCONTEXT: ${item.context === null ? "(this is the opening of the story)" : tail(item.context, 600)}\nORIGINAL: ${tail(item.original, 1200)}`).join("\n\n")}

Return one entry in items for each item, in order.`;
  const result = await llm.ask("alternatives", prompt, Alternatives, () => {
    const random = fakeRandom(prompt);
    return { items: items.map(() => ({ takes: Array.from({ length: count }, () => fakeProse(random)) })) };
  });
  return items.map((_, index) => (result.items[index]?.takes ?? []).filter((take) => take.trim().length > 0));
}

export async function askDirections(llm, spec, bibleValue, context, count) {
  const prompt = `${bibleValue}

The story so far ends with:
${context.map((text) => `<part>${tail(text, 600)}</part>`).join("\n")}

List ${count} clearly different directions a writer could take the story from this exact point. Each direction is one sentence. Mix the safe, the strange, the comic, the tragic and the absurd.`;
  const result = await llm.ask("directions", prompt, Directions, () => {
    const random = fakeRandom(prompt);
    return { directions: Array.from({ length: count }, () => fakeProse(random, 10)) };
  });
  return result.directions;
}

export async function askChoices(llm, spec, bibleValue, context, depth, maxDepth) {
  const prompt = `${bibleValue}

This is a second-person branching story. The reader is at step ${depth} of ${maxDepth}.
${context.length === 0 ? "The story has not started yet. Write three different openings." : `The path so far ends with:\n${context.map((text) => `<part>${tail(text, 500)}</part>`).join("\n")}\nWrite three different things the reader can do next, and what happens.`}
Each choice has an instruction (the reader's choice, 3 to 10 words, like "Open the cellar door") and a text (60 to 140 words of what happens).${depth === maxDepth ? " These are endings: each text closes the story." : ""} ${language(spec)}`;
  const result = await llm.ask("choices", prompt, Choices, () => {
    const random = fakeRandom(prompt);
    return { choices: [0, 1, 2].map((index) => ({ instruction: `Choice ${index + 1}`, text: fakeProse(random) })) };
  });
  return result.choices.slice(0, 3);
}

export async function askTurns(llm, spec, bibleValue, scene, previousScene, count, names) {
  const prompt = `${bibleValue}

This is a roleplay chat. The user plays ${names.user}; the character is ${names.char}.
Scene: ${scene.title} — ${scene.summary}
Previous scene: ${previousScene ?? "none: this is the first scene"}
Write ${count} chat turns that alternate between user and char, starting with user. User turns are 5 to 60 words, often with actions in asterisks like *sets down the mug*. Char turns are 40 to 160 words of narration and dialogue. In about one char turn in ten, write the literal token {{user}} where the user's name would go.`;
  const result = await llm.ask("turns", prompt, Turns, () => {
    const random = fakeRandom(prompt);
    return { turns: Array.from({ length: count }, (_, index) => ({
      speaker: index % 2 === 0 ? "user" : "char", text: fakeProse(random, index % 2 === 0 ? 12 : 60)
    })) };
  });
  return result.turns.filter((turn) => turn.text.trim().length > 0);
}
