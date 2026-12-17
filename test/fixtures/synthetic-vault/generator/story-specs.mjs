// The generated stories. Shapes mimic real use: re-rolled parts, forks into
// other directions, forks of forks, a writer's small edits, chapters, Facts.
// "ledger" is the very large story; "doors" and "maze" are the very wide ones.

export const STORIES = [
  {
    id: "lantern", title: "Lantern Market", genre: "cozy fantasy mystery in a town whose market only opens at night",
    main: 220, chapterParts: 28, facts: 14,
    forks: { count: 10, len: [5, 25], nest: 1, nestP: 0.4 },
    retakes: { p: 0.25, n: [2, 4] }, edits: { p: 0.08 }
  },
  {
    id: "orbit", title: "Cold Orbit", genre: "hard science fiction aboard a failing research station around a gas giant",
    main: 600, chapterParts: 40, facts: 24,
    forks: { count: 22, len: [6, 40], nest: 3, nestP: 0.5 },
    retakes: { p: 0.15, n: [2, 3] }, edits: { p: 0.06 }
  },
  {
    id: "ledger", title: "The Long Ledger", genre: "multigenerational family saga around a small shipping firm, 1890 to 1990",
    main: 5000, chapterParts: 40, facts: 40,
    forks: { count: 250, len: [5, 45], nest: 2, nestP: 0.3 },
    retakes: { p: 0.08, n: [2, 3] }, edits: { p: 0.08 }
  },
  {
    id: "doors", title: "Hundred Doors", genre: "locked-room detective mystery in a hotel with too many doors",
    main: 150, chapterParts: 25, facts: 12,
    forks: { count: 4, len: [5, 12], nest: 0, nestP: 0 },
    retakes: { p: 0.2, n: [2, 3] },
    wide: {
      rootTakes: 60,
      hugeRetake: { at: 12, n: 300 },
      fan: { at: 40, n: 50, len: [5, 15] },
      twoLevel: { at: 90, n: 12, sub: 10 }
    }
  },
  {
    id: "maze", title: "The Ash House", genre: "second-person gothic horror where the reader chooses each step",
    facts: 8, ternary: { depth: 7 }
  },
  {
    id: "draft", title: "Second Draft", genre: "contemporary romance between two rival literary translators",
    main: 300, chapterParts: 30, facts: 10,
    rerolls: { p: 1, n: [4, 4] }, edits: { p: 0.3, n: [1, 2] },
    partLength: "Each part is 60 to 140 words."
  },
  {
    id: "journal", title: "Night Shift Journal", genre: "diary of a night nurse in a small coastal hospital, one entry per part",
    main: 3000, chapterParts: 50, facts: 6,
    retakes: { p: 0.03, n: [2, 2] },
    partLength: "Each part is one diary entry of 1 to 3 sentences. Many start with a time, like \"02:40 —\"."
  },
  {
    id: "tavern", title: "The Copper Kettle", genre: "roleplay chat in a frontier tavern; the user plays a traveler",
    facts: 8, roleplay: { scenes: 10, turnsPerScene: 40, swipes: [1, 5], user: "Wren", char: "Brannoc" }
  },
  {
    id: "ame", title: "雨の図書館", genre: "quiet literary fiction about a library that only opens when it rains",
    language: "Japanese", main: 80, chapterParts: 20, facts: 6,
    forks: { count: 3, len: [4, 10], nest: 0, nestP: 0 },
    retakes: { p: 0.3, n: [2, 3] },
    partLength: "Each part is 80 to 300 Japanese characters."
  },
  {
    id: "qamar", title: "حكاية القمر الأخير", genre: "fable about the last keeper of the moon in a desert city",
    language: "Arabic", main: 40, chapterParts: 20, facts: 4,
    retakes: { p: 0.2, n: [2, 2] },
    partLength: "Each part is 30 to 100 words."
  }
];
