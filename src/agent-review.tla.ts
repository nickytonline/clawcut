// Bounded model of src/agent-review.ts up to publication of a proposal.
// Keep the last accepted ASK as evidence even after XState clears its request.
type Id = "a" | "b";
export let phase: "idle" | "running" | "stopping" | "review" = "idle";
export let latest: Id | null = null;
export let proposal: Id | null = null;
let reply: Id | null = null;

export function reset() {
  phase = "idle";
  latest = null;
  reply = null;
  proposal = null;
}

export function ask(id: Id) {
  if (phase !== "idle" && phase !== "review") {
    return;
  }
  phase = "running";
  latest = id;
  reply = null;
  proposal = null;
}

export function cancel() {
  if (phase === "running") {
    phase = "stopping";
  }
}

export function cancelFailed() {
  if (phase === "stopping") {
    phase = "running";
  }
}

// Cancellation is a request. FINISH can win the race while stopping.
export function finish(request: Id, owner: Id | null) {
  if (phase !== "running" && phase !== "stopping") {
    return;
  }
  if (request !== latest) {
    return;
  }
  if (owner === null) {
    reset();
    return;
  }
  if (owner !== request) {
    return;
  }
  phase = "review";
  reply = request;
  proposal = owner;
}

export const onlyCurrentProposal = () =>
  phase === "review"
    ? latest !== null && reply === latest && proposal === latest
    : reply === null && proposal === null;
