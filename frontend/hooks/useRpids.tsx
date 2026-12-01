import { useQuery } from "@tanstack/react-query";
import type { Rpid } from "model";
import { getter } from "../client/fetchers";
import { useFeatures } from "./useFeatures";

const API_ENDPOINT =
  process.env.NEXT_PUBLIC_API_ENDPOINT || "http://localhost:3001";

export interface UseRpidsState {
  rpids: Rpid[] | undefined;
  isLoading: boolean;
  isError: boolean;
  /** True once a request for the plans has finished, whether or not it failed. */
  isFetched: boolean;
  /** Requests the plans again, even if they are not yet stale, and resolves with the answer. */
  refetch: () => Promise<Pick<UseRpidsState, "rpids" | "isError">>;
}

/**
 * The authenticated user's Research Plan IDs (RPIDs), sourced from the Data
 * Management Planner (DMP) API via the transcription API.
 */
export const useRpids = (): UseRpidsState => {
  const { features } = useFeatures();
  const query = useQuery({
    queryKey: ["rpids"],
    queryFn: async (): Promise<Rpid[]> => {
      const rpids = await getter({ apiUrl: API_ENDPOINT, resource: "rpid" });
      if (rpids === undefined) {
        // getter resolves undefined on transient auth token failures; throw
        // so react-query retries instead of reporting an error.
        throw new Error("Auth token unavailable, retrying");
      }
      return rpids;
    },
    staleTime: 60 * 1000,
    retry: 3,
    enabled: !!features?.rpid,
  });

  return {
    rpids: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    isFetched: query.isFetched,
    refetch: async () => {
      const { data, isError } = await query.refetch();
      return { rpids: data, isError };
    },
  };
};
