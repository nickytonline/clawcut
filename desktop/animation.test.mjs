import { expect, it } from "vite-plus/test";
import { animationTarget, animationPrompt } from "./animation.mjs";
import { modelRequest } from "./openclaw.mjs";
import { sample } from "../src/sample";

const prompt = (question, selected = "c0", reference) =>
  JSON.stringify({ question, selected, reference });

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
