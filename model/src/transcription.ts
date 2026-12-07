import supportedTranscriptionLanguagesJson from "./supported_transcription_languages.json";
import supportedTranslationLanguagesJson from "./supported_translation_languages.json";

export enum TranscriptionJobStatus {
  QUEUED = "QUEUED",
  IN_PROGRESS = "IN_PROGRESS",
  FAILED = "FAILED",
  COMPLETED = "COMPLETED",
}

export interface Transcription {
  pk: string;
  sk: string;
  metadata: {
    filetype: string;
    languagecode: string;
    languages?: string;
    mimetype: string;
    filename: string;
    generatesummary: string;
    enablepiiredaction: string;
    targetlanguage?: string;
    rpid?: string;
  };
  date: string;
  /**
   * When the upload was processed. Later updates rewrite `date` and leave
   * this alone.
   */
  startedAt?: string;
  /**
   * The RPID the DMP confirmed at upload. Absent when the upload was rejected
   * or the `rpid` flag was off.
   */
  rpid?: string;
  /**
   * The upload handler's decision on the upload, written with the record so
   * that every delivery of the upload's event follows it. Absent from records
   * written before the decision was recorded.
   */
  accepted?: boolean;
  /**
   * The uploader's QUT username, copied from their usage profile at upload.
   * Only set while the usage log is on.
   */
  username?: string;
  /**
   * Whether the usage log was on when the upload was processed. Only these
   * jobs get a usage record, as only their uploaders could have seen the log
   * described on the landing page.
   */
  usageLogged?: boolean;
  downloadKey?: string;
  summaryKey?: string;
  translationKey?: string;
  /**
   * The language Transcribe names in its output, as it does for a job that
   * identifies languages. For a multi-language job this is the one spoken for
   * longest.
   */
  identifiedLanguage?: string;
  /**
   * The media format Transcribe detected, such as `mp3` or `mp4`, read from
   * the job when it finishes.
   */
  mediaFormat?: string;
  audioSeconds?: number;
  summaryUsage?: {
    inputTokens?: number;
    outputTokens?: number;
  };
  /**
   * The outcome of the latest attempt at a summary, and the Bedrock model it
   * asked. A failure before the model was asked has no `modelId`. A failed
   * attempt that Lambda retries is replaced by the retry's.
   */
  summaryJob?: {
    status: "COMPLETED" | "FAILED";
    modelId?: string;
    message?: string;
  };
  translationCharacters?: number;
  translationJob?: {
    jobId: string;
    status: string;
    message?: string;
    /**
     * Translate's submit and end times. A translation settled without
     * Translate, by copying the transcript or failing before Translate
     * accepted it, has both set to when that happened.
     */
    startedAt?: string;
    completedAt?: string;
  };
  ttl: number;
  jobStatusUpdated?: {
    detail: {
      TranscriptionJobStatus: string;
      FailureReason?: string;
    };
  };
  transcriptionResponse?: {
    TranscriptionJob?: {
      TranscriptionJobStatus: TranscriptionJobStatus;
      ContentRedaction?: {
        RedactionType: string;
        RedactionOutput: string;
      };
      LanguageCode?: string;
      LanguageCodes?: [{ LanguageCode: string }];
      LanguageOptions: string[];
    };
  };
  uploadEvent: {
    object: {
      size: number;
      key: string;
    };
  };
}

export const mapTranscriptionStatus = (
  transcription: Transcription | undefined,
) =>
  ((transcription?.jobStatusUpdated?.detail.TranscriptionJobStatus ||
    transcription?.transcriptionResponse?.TranscriptionJob
      ?.TranscriptionJobStatus) as TranscriptionJobStatus) ?? undefined;

export const enableGenerateSummary = (transcription: Transcription): boolean =>
  transcription.metadata.generatesummary &&
  JSON.parse(transcription.metadata.generatesummary);

export const enableTranslation = (transcription: Transcription): boolean =>
  !!transcription.metadata.targetlanguage &&
  transcription.metadata.targetlanguage.length > 0;

/**
 * All Amazon Translate source language codes, keyed by language code with the
 * human-readable name as the value. This is the single source of truth for
 * which languages are supported as translation targets (and sources).
 */
export const SUPPORTED_TRANSLATION_LANGUAGES: Record<string, string> =
  supportedTranslationLanguagesJson;

/**
 * All Amazon Transcribe locale codes, keyed by locale with the human-readable
 * name as the value.
 */
export const SUPPORTED_TRANSCRIPTION_LANGUAGES: Record<string, string> =
  supportedTranscriptionLanguagesJson;

/**
 * Amazon Transcribe locales (e.g. "en-US") map onto Amazon Translate source
 * language codes, which are mostly the 2-letter ISO prefix but with a handful
 * of region-specific exceptions. Anything not listed falls back to the locale's
 * 2-letter prefix.
 */
const TRANSCRIBE_TO_TRANSLATE_SOURCE: Record<string, string> = {
  "zh-CN": "zh",
  "zh-TW": "zh-TW",
  "pt-BR": "pt",
  "pt-PT": "pt-PT",
  "fr-CA": "fr-CA",
  "es-MX": "es-MX",
};

const TRANSLATE_SUPPORTED_SOURCE_CODES: ReadonlySet<string> = new Set(
  Object.keys(SUPPORTED_TRANSLATION_LANGUAGES),
);

/**
 * Returns the Amazon Translate source language code for a Transcribe locale,
 * or undefined if the locale maps to a language Translate does not support.
 */
export const toTranslateSourceCode = (
  transcribeLocale: string,
): string | undefined => {
  const code =
    TRANSCRIBE_TO_TRANSLATE_SOURCE[transcribeLocale] ??
    transcribeLocale.split("-")[0];
  return TRANSLATE_SUPPORTED_SOURCE_CODES.has(code) ? code : undefined;
};

export const translationStatus = (
  transcription: Transcription,
): string | undefined => transcription.translationJob?.status;

/**
 * Terminal Amazon Translate batch job states that mean no translation artifact
 * will be produced.
 */
const FAILED_TRANSLATION_STATUSES = [
  "FAILED",
  "STOPPED",
  "COMPLETED_WITH_ERROR",
];

export const isTranslationFailed = (transcription: Transcription): boolean => {
  const status = translationStatus(transcription);
  return !!status && FAILED_TRANSLATION_STATUSES.includes(status);
};
