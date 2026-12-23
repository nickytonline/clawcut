import { useMutation } from "@tanstack/react-query";
import type { MutationFunction, UseMutationOptions } from "@tanstack/react-query";

type Command<Result, Input> = Pick<
  UseMutationOptions<Result, Error, Input>,
  "mutationKey" | "onSuccess" | "onError"
> & { mutationFn: MutationFunction<Result, Input> };

// One-shot IPC and clipboard commands have no query to invalidate. Their
// results belong to the caller (e.g. the undo store or a workflow actor).
// Never replay a command or retain inactive project snapshots in the cache.
export function useLocalCommand<Result, Input = void>(options: Command<Result, Input>) {
  return useMutation({ ...options, retry: false, gcTime: 0 });
}
