import { useMutation, useQueryClient } from "@tanstack/react-query";
import { deleter } from "../client/fetchers";

const API_ENDPOINT =
  process.env.NEXT_PUBLIC_API_ENDPOINT || "http://localhost:3001";

export interface UseDeleteTranscriptionProps {
  jobId: string;
}

export interface UseDeleteTranscriptionState {
  deleteTranscription: () => void;
  isDeleting: boolean;
  isDeleted: boolean;
  error: Error | null;
  reset: () => void;
  /** Drops the queries that poll the job, once nothing shows it. */
  forgetTranscription: () => void;
}

/** Deletes the job and everything it created. */
export const useDeleteTranscription = ({
  jobId,
}: UseDeleteTranscriptionProps): UseDeleteTranscriptionState => {
  const queryClient = useQueryClient();
  const { mutate, isPending, isSuccess, error, reset } = useMutation({
    mutationFn: () =>
      deleter({ apiUrl: API_ENDPOINT, resource: "transcription", id: jobId }),
  });

  return {
    deleteTranscription: () => mutate(),
    isDeleting: isPending,
    isDeleted: isSuccess,
    error,
    reset,
    forgetTranscription: () => {
      queryClient.removeQueries({ queryKey: ["transcription", jobId] });
      queryClient.removeQueries({
        queryKey: ["transcription.summary", jobId],
      });
    },
  };
};
