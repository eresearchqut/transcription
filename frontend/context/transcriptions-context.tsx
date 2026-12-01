import type { Transcription } from "model";
import {
  type Context,
  createContext,
  type FunctionComponent,
  type PropsWithChildren,
  useEffect,
  useState,
} from "react";
import { getter } from "../client/fetchers";

const API_ENDPOINT =
  process.env.NEXT_PUBLIC_API_ENDPOINT || "http://localhost:3001";

export interface TranscriptionsContextState {
  transcriptionsLoading: boolean;
  transcriptions: Transcription[];
}

export interface TranscriptionsContextOperations {
  removeTranscription: (jobId: string) => void;
}

export const TranscriptionsContext: Context<
  TranscriptionsContextState & TranscriptionsContextOperations
> = createContext(
  {} as TranscriptionsContextState & TranscriptionsContextOperations,
);

export const TranscriptionsContextProvider: FunctionComponent<
  PropsWithChildren
> = ({ children }) => {
  const [state, setState] = useState<TranscriptionsContextState>({
    transcriptionsLoading: true,
    transcriptions: [],
  });

  useEffect(() => {
    getter({ apiUrl: API_ENDPOINT, resource: "transcription" })
      .then((data) => {
        setState((current) => ({
          ...current,
          // A transient auth/token failure resolves `getter` to `undefined`;
          // keep the current (initially empty) list rather than storing
          // `undefined`, which would break consumers that read
          // `transcriptions.length`.
          transcriptions: data ?? current.transcriptions,
          transcriptionsLoading: false,
        }));
      })
      .catch((error) => {
        // Network error or API rejection: clear the loading state so the page
        // recovers (shows the empty state) instead of the spinner forever.
        console.debug("Failed to load transcriptions", error);
        setState((current) => ({ ...current, transcriptionsLoading: false }));
      });
  }, []);

  const removeTranscription = (jobId: string) =>
    setState((current) => ({
      ...current,
      transcriptions: current.transcriptions.filter(({ sk }) => sk !== jobId),
    }));

  return (
    <TranscriptionsContext.Provider
      value={{
        ...state,
        removeTranscription,
      }}
    >
      {children}
    </TranscriptionsContext.Provider>
  );
};
