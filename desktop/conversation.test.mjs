import { expect, it, vi } from "vite-plus/test";
import {
  apply,
  chatContext,
  context,
  conversation,
  prepareReply,
  recentTurns,
} from "../out/model.js";
import { sample } from "../src/sample";
import { directTrim } from "./direct-trim.mjs";
import { requestedClip, requestedEdit } from "./edit-intent.mjs";
import { runTrim } from "./media-mcp.mjs";

const question = "Cut the selected clip by five seconds starting from the beginning.";
const original = sample();
const cut = { op: "trim", id: "c0", offset: 150, frames: 210 };
const edited = apply(original, [cut]);
const message = {
  model: "test",
  chatId: "legacy",
  question,
  answer: "Here is your proposed edit.",
};
const { changes } = prepareReply(original, { answer: message.answer, edits: [cut] });
const applied = { ...message, review: { request: "r1", outcome: "applied", changes } };
const discussion = { ...message, question: "How long is it now?", answer: "Seven seconds." };

it("retains recent discussion and edit outcomes without replaying historical commands", () => {
  const turns = conversation.parse([{ ...message, question: "Old topic" }, applied, discussion]);
  const memory = chatContext(edited, [...turns, { ...discussion, question: "What about pacing?" }]);
  const prompt = context(edited, "Mute it.", 0, "c0", memory);
  expect(prompt).not.toContain(question);
  expect(prompt).not.toContain(message.answer);
  expect(prompt).not.toContain("Old topic");
  expect(prompt).not.toContain("a0");
  expect(JSON.parse(prompt)).toMatchObject({
    question: "Mute it.",
    followUpClipId: "c0",
    previousActions: [{ turn: 1, outcome: "applied", changes: [{ clipId: "c0" }] }],
    conversation: [
      { turn: 2, user: discussion.question },
      { turn: 3, user: "What about pacing?" },
    ],
  });
  expect(chatContext(edited, [])).toBeUndefined();
});

it.each(["dismissed", "undone"])("does not revive a %s proposal", (outcome) => {
  const review = { ...applied.review, outcome };
  const memory = chatContext(original, [{ ...message, review }]);
  expect(memory.previousActions[0].outcome).toBe(outcome);
  expect(memory.followUpClipId).toBeUndefined();
  expect(memory.revision).toBeUndefined();
  expect(
    directTrim(original, "Actually, make that three seconds.", 0, "c0", review),
  ).toBeUndefined();
});

it.each([
  [question, 0, 150, 210],
  ["Cut 5 seconds from the beginning of Dashboard.mov", 0, 150, 210],
  ["Actually, make that three seconds.", 1, 90, 270],
  ["Take another two seconds off.", 1, 210, 150],
])("calculates from the correct in point for %s", async (text, prior, offset, frames) => {
  const project = prior ? edited : original;
  const messages = prior ? [applied, discussion] : [];
  const review = recentTurns(messages).findLast((turn) => turn.review)?.review;
  const memory = chatContext(project, messages);
  const args = directTrim(project, text, 0, "c0", review);
  const result = await runTrim({ project, question: text, memory, publish: vi.fn() }, args);
  expect(result.edits).toEqual([{ ...cut, offset, frames }]);
  expect(apply(project, result.edits, memory?.revision).clips[0]).toMatchObject({ offset, frames });
});

it("only restores the start of an unchanged applied cut within its previous range", () => {
  const before = apply(original, [{ ...cut, offset: 30, frames: 330 }]);
  const prior = prepareReply(before, { answer: "Trim", edits: [cut] });
  const history = [{ ...message, review: { ...applied.review, changes: prior.changes } }];
  const { revision } = chatContext(edited, history);
  expect(() => apply(edited, [{ ...cut, offset: 0, frames: 360 }], revision)).toThrow();
  expect(() => apply(edited, [{ ...cut, offset: 60, frames: 290 }], revision)).toThrow();
  const stale = apply(edited, [{ ...cut, frames: 209 }]);
  expect(chatContext(stale, history).revision).toBeUndefined();
});

it.each([
  "How long is it now?",
  "What do you think of the pacing?",
  "What if I cut it again?",
  "Don't trim the clip.",
  "Can you explain that trim?",
  "Take a look at it.",
  "Mute the selected clip.",
  "Do it again.",
  "Summarize this cut",
  "Review open notes",
])("does not authorize a trim on %s", (text) => expect(requestedEdit(text, "trim")).toBe(false));

it.each([
  ["Mute it.", "mute"],
  ["Can you cut that clip in half?", "trim"],
  ["Suggest tighter trims", "trim"],
  ["Please move that clip to the start.", "move"],
  ["Add a note here.", "comment"],
  ["Set the layout to fill.", "layout"],
  ["Mark the note addressed.", "note"],
  [
    "Remove dead air from the beginning and end of the selected clip. Keep pauses in the middle.",
    "trim",
  ],
])("permits a fresh request: %s", (text, op) => expect(requestedEdit(text, op)).toBe(true));

it("blocks replay on a historical target when the latest request selects another clip", () => {
  const options = {
    project: edited,
    question: "Mute the selected clip.",
    selected: "c1",
    memory: chatContext(edited, [applied]),
  };
  expect(requestedClip(options, "c0")).toBe(false);
  expect(requestedClip(options, "c1")).toBe(true);
  expect(requestedClip({ ...options, question: "Mute Projects.mov." }, "c0")).toBe(false);
  expect(
    requestedClip(
      { ...options, question: "Actually, make that three seconds.", memory: undefined },
      "c0",
    ),
  ).toBe(false);
});

it("resolves an explicit selection before a filename like clip.mp4", () => {
  const project = sample();
  project.assets[0].name = "clip.mp4";
  const options = { project, question: "Mute this clip.", selected: "c1" };
  expect(requestedClip(options, "c0")).toBe(false);
  expect(requestedClip(options, "c1")).toBe(true);
  expect(requestedClip({ ...options, selected: undefined }, "c0")).toBe(false);
  expect(requestedClip({ ...options, question: "Mute clip.mp4." }, "c0")).toBe(true);
});
