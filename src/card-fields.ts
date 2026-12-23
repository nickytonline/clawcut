import type { CardAsset, Project } from "./model";

export function cardUsage(project: Project, card?: CardAsset) {
  const placements = card ? project.clips.filter((c) => c.asset === card.id).length : 0;
  return { placements, saveCardLabel: placements > 1 ? "Update all " + placements : "Save card" };
}

export function styleFields(data: FormData) {
  return {
    family: data.get("family"),
    size: Number(data.get("size")),
    weight: data.get("weight"),
    subtitleSize: Number(data.get("subtitleSize")),
    italic: data.has("italic"),
    color: data.get("color"),
    subtitleColor: data.get("subtitleColor"),
    background: data.get("background"),
  };
}

export function readCard(data: FormData) {
  const start = data.has("fadeIn");
  const end = data.has("fadeOut");
  return {
    card: String(data.get("card")).trim(),
    subtitle: String(data.get("subtitle")).trim() || undefined,
    cardStyle: styleFields(data),
    fade: start === end ? start : start ? "in" : "out",
    frames: Number(data.get("frames")),
    cardTiming: {
      fadeFrames: Number(data.get("fadeFrames")),
      leadFrames: Number(data.get("leadFrames")),
      tailFrames: Number(data.get("tailFrames")),
    },
  };
}
