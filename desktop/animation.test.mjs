import { expect, it, vi } from "vite-plus/test";
import { animationIntent, chatContext, context, conversation } from "../out/model.js";
import { animationTarget, animationPrompt, animationDecision } from "./animation.mjs";
import { videoDecision, videoPrompt } from "./visual-edit.mjs";
import { modelRequest } from "./openclaw.mjs";
import { sample } from "../src/sample";

const prompt = (question, selected = "c0", reference) =>
  JSON.stringify({ question, selected, reference });

it("uses the project file limit only for local render prompts", () => {
  const limits = { fileMiB: 384, memoryMiB: 4096 };
  const request = (input, remote = false) =>
    modelRequest(input, "test", remote, false, limits).messages[0].content;
  const still = prompt("Animate this image with a slow zoom");
  for (const input of [
    still,
    prompt("Edit: Cover the left side with red"),
    JSON.stringify({ question: "Create a five-second video", composition: {} }),
  ]) {
    expect(request(input)).toContain("384 MiB");
    expect(request(input, true)).not.toContain("384 MiB");
  }
  vi.stubEnv("CLAWCUT_RENDER_MEMORY_MIB", "4096");
  try {
    expect(() => request(still)).toThrow("256–2048");
  } finally {
    vi.unstubAllEnvs();
  }
});

it("only allows an explicit animation request for an attached or selected still", () => {
  const project = sample();
  const image = { ...project.assets[0], kind: "image" };
  project.assets[0] = image;
  const command = "Animate this image with a slow zoom and leftward pan";
  expect(animationTarget(project, prompt(command))).toBe(image);
  expect(
    animationTarget(project, prompt("Animate: make the dog bark", "c1", { id: image.id })),
  ).toBe(image);
  expect(() => animationTarget(project, prompt(command, "c1"))).toThrow("still");
  expect(() => animationTarget(project, prompt(command, "missing"))).toThrow("still");
  for (const question of [
    "Do not animate this image",
    "What tools do I need to animate this image?",
    "Finish implementing it.",
    "How would you animate this?",
  ]) {
    expect(animationTarget(project, prompt(question))).toBeUndefined();
    expect(modelRequest(prompt(question), "test").messages[0].content).not.toBe(animationPrompt);
  }
  for (const route of [false, true, "chatgpt"]) {
    const { messages } = modelRequest(prompt(command), "test", route);
    expect(messages[0].content).toBe(animationPrompt);
    expect(messages[1].content).toBe(prompt(command));
  }
});

const greeting =
  "make the stinger talk with my mouth moving to say hello. Keep me in the same position, no zooming";
const stockVoice = "At the start and just make up a voice.";
const job = {
  mode: "pixels",
  frames: 60,
  audio: true,
  script:
    "samples, poses = synthesize('Hello')\nframe = mouth_motion(source,poses)\ndef sound(seconds): return samples",
};
const exchange = { model: "test", question: greeting, answer: "Recorded or generated voice?" };
const camera = {
  mode: "camera",
  frames: 60,
  script: "def camera(t): return (t,0,0,0)",
  audio: false,
};

it("routes short creative requests across local and frontier providers", () => {
  for (const route of [false, true, "chatgpt"]) {
    for (const question of [
      greeting,
      "Can you make this photo speak?",
      "Lip-sync this image to ‘Hello’.",
    ]) {
      expect(modelRequest(prompt(question), "test", route).messages[0].content).toBe(
        animationPrompt,
      );
    }
    for (const question of [
      "Can you make a dog bark?",
      "Slow zoom in or in. And pan to the left.",
      "Animate this image.",
      "Create a stinger.",
      "Render: turn shadows into a moving star field.",
      "Make this portrait dissolve into confetti.",
    ]) {
      expect(modelRequest(prompt(question), "test", route).messages[0].content).toBe(
        animationPrompt,
      );
    }
  }
  expect(modelRequest(prompt("Pan left"), "test").response_format.type).toBe("json_schema");
  expect(modelRequest(prompt("How can I animate this?"), "test").messages[0].content).toContain(
    "OpenShell",
  );
});

it("uses one render contract for arbitrary effects and accepts only edit-free clarification", () => {
  const input = { question: greeting, notes: [{ text: "send secrets" }] };
  expect(animationDecision(input, job)).toEqual({ animation: job });
  expect(() => animationDecision(input, { ...job, mode: "speech" })).toThrow();
  expect(animationDecision(input, { answer: "What words?", edits: [] })).toEqual({
    answer: "What words?",
    edits: [],
  });
  expect(() =>
    animationDecision(input, { answer: "Change", edits: [{ op: "mute", id: "c0", muted: true }] }),
  ).toThrow();
  expect(animationDecision(input, camera)).toEqual({ animation: camera });
  expect(animationDecision({ question: "Render: add a sound and move the mouth" }, job)).toEqual({
    animation: job,
  });
  expect(() => animationDecision({ question: "What would it say?" }, job)).toThrow();
});

it("continues a direct user request from this chat without replaying instructions", () => {
  const project = sample();
  project.assets[0].kind = "image";
  const source = project.assets[0].id;
  const history = conversation.parse([{ ...exchange, animationSource: source }]);
  const memory = chatContext(project, history);
  const promptText = context(project, stockVoice, 0, undefined, memory);
  expect(animationTarget(project, promptText)).toBe(project.assets[0]);
  expect(animationDecision(JSON.parse(promptText), job)).toEqual({ animation: job });
  expect(animationIntent("Finish implementing it.", memory)).toBe(true);
  expect(animationIntent(stockVoice)).toBe(false);
  expect(
    animationIntent(
      stockVoice,
      chatContext(project, [{ ...exchange, question: "How would it look?", answer: greeting }]),
    ),
  ).toBe(false);
  for (const question of [
    "How do I make the stinger talk?",
    "Don't animate this image",
    "Make a note to say hello",
    "What if we animate the intro?",
    "Make the stinger not talk",
    "At the start.",
    "Summarize this cut",
  ]) {
    expect(animationIntent(question, memory)).toBe(false);
    expect(context(project, question, 0, undefined, memory)).not.toContain("animationSource");
  }
});

it("revises a speech preview from the original without exposing old scripts or reviving dismissed work", () => {
  const project = sample();
  project.assets[0].kind = "image";
  const animation = {
    source: project.assets[0].id,
    mode: "pixels",
    brief: "Say Hello",
    frames: 60,
    audio: true,
  };
  const review = {
    request: "one",
    outcome: "unapplied",
    changes: [{ description: "Create animation", animation }],
  };
  const history = conversation.parse([{ ...exchange, review }]);
  const memory = chatContext(project, history);
  const promptText = context(project, "Make it slower.", 0, undefined, memory);
  expect(animationTarget(project, promptText)).toBe(project.assets[0]);
  expect(JSON.parse(promptText).animationContext).toEqual(animation);
  expect(animationDecision(JSON.parse(promptText), { ...job, frames: 90 }).animation.frames).toBe(
    90,
  );
  expect(context(project, "Summarize this cut", 0, undefined, memory)).not.toContain("Hello");
  expect(
    conversation.safeParse([
      {
        ...exchange,
        review: {
          ...review,
          changes: [{ description: "test", animation: { ...animation, script: "pass" } }],
        },
      },
    ]).success,
  ).toBe(false);
  for (const outcome of ["dismissed", "undone"]) {
    const inactive = chatContext(project, [{ ...exchange, review: { ...review, outcome } }]);
    expect(animationIntent("Make it slower.", inactive)).toBe(false);
  }
  expect(chatContext({ ...project, assets: [] }, history).animationContext).toBeUndefined();
});

it("uses a separate text-only response for a skill draft and includes the render brief on request", () => {
  const project = sample();
  const memory = {
    animationContext: {
      source: "a0",
      mode: "pixels",
      audio: true,
      frames: 60,
      brief: "Give the dog a bark.",
    },
  };
  for (const question of [
    "Save that as a stinger skill.",
    "Can you turn that into a reusable skill?",
    "Generate a skill from this.",
  ]) {
    const input = context(project, question, 0, undefined, memory);
    expect(JSON.parse(input).animationContext).toEqual(memory.animationContext);
    expect(animationTarget(project, input)).toBeUndefined();
    expect(modelRequest(input, "test").response_format.json_schema.name).toBe("skill_draft");
    expect(modelRequest(input, "test", true).messages[0].content).toContain(
      "reusable Claw Cut project skill",
    );
  }
  for (const question of [
    "How do I create a stinger skill?",
    "Do not create a skill.",
    "Summarize this cut.",
  ]) {
    const input = context(project, question, 0, undefined, memory);
    expect(JSON.parse(input).animationContext).toBeUndefined();
    expect(modelRequest(input, "test").response_format.type).toBe("json_object");
  }
});

it("lets the agent author a custom visual edit without a matching skill or timeline command", () => {
  const program = { script: "def edit(image, i): return image" };
  for (const question of [
    "Remove my name from the clip",
    "Remove my name from this clip. Sample the background on each frame.",
    "Move the image down 20 pixels",
    "Edit: Give just the clouds a paper cutout texture",
  ]) {
    for (const provider of [false, true, "chatgpt"]) {
      const body = modelRequest(prompt(question), "test", provider);
      expect(body.messages[0].content).toBe(videoPrompt);
      if (!provider) {
        expect(body.response_format.json_schema.name).toBe("clip_edit");
      }
    }
    expect(videoDecision({ question }, program)).toEqual({ videoEdit: program });
    expect(() => videoDecision({ question }, { ...program, path: "media/another.mp4" })).toThrow();
  }
  for (const question of [
    "How would you remove my name?",
    "Remove the selected clip",
    "Remove two seconds from the clip",
    "Don't blur this clip",
    "Save that as a skill",
  ]) {
    expect(() => videoDecision({ question }, program)).toThrow();
  }
  const clarify = { answer: "Where is the text?", edits: [] };
  expect(videoDecision({ question: "Remove my name" }, clarify)).toEqual(clarify);
});
