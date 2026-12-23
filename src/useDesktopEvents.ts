import { useEffect, useEffectEvent } from "react";
import { mediaJob } from "./model";
import type { AgentReview } from "./agent-review";

export function useDesktopCommands(handle: (action: string) => void) {
  const desktop = window.desktop;
  const onCommand = useEffectEvent(handle);
  useEffect(() => {
    const unsubscribe = desktop?.listen(onCommand);
    return () => unsubscribe?.();
  }, [desktop]);
}

export function useMediaJobEvents(session: string | undefined, review: AgentReview) {
  const desktop = window.desktop;
  useEffect(() => {
    if (!session) {
      return;
    }
    return desktop?.onMediaJob?.((value) => {
      const event = mediaJob.safeParse(value);
      if (event.success && event.data.session === session) {
        review.send({ type: "JOB", job: event.data });
      }
    });
  }, [desktop, session, review]);
}
