import {
  mapTranscriptionStatus,
  type Transcription,
  type UsageRecord,
  usagePartitionKey,
  usageSortKey,
} from "model";
import { addToUsageRecord } from "../repository/usageRepository";

const TERMINAL_STATUSES = ["COMPLETED", "FAILED"];

const parseBoolean = (value?: string): boolean => {
  try {
    return !!value && JSON.parse(value.toLowerCase()) === true;
  } catch {
    return false;
  }
};

const splitLanguages = (value?: string): string[] | undefined => {
  const languages = (value ?? "")
    .split(/,\s?/)
    .map((language) => language.trim())
    .filter(Boolean);
  return languages.length > 0 ? languages : undefined;
};

// The response stored at upload names a language only when the job was
// started with one. A language Transcribe identifies is read from its output.
const resolvedLanguage = (record: Transcription): string | undefined =>
  record.identifiedLanguage ??
  record.transcriptionResponse?.TranscriptionJob?.LanguageCode;

type MeteredRecord = Pick<
  Transcription,
  "audioSeconds" | "summaryUsage" | "translationCharacters"
>;

/** The units AWS bills for, which a job's handlers measure. */
const meteredUsage = (record: MeteredRecord) => ({
  audioSeconds: record.audioSeconds,
  summaryInputTokens: record.summaryUsage?.inputTokens,
  summaryOutputTokens: record.summaryUsage?.outputTokens,
  translationCharacters: record.translationCharacters,
});

export const toUsageRecord = (record: Transcription): UsageRecord => {
  const metadata = record.metadata ?? ({} as Transcription["metadata"]);
  const status = mapTranscriptionStatus(record);
  const timestamp = record.date ?? new Date().toISOString();
  // Every update rewrites date, so it is the start only in the job's first
  // image, which the projection can miss.
  const startedAt = record.startedAt ?? timestamp;

  return {
    pk: usagePartitionKey(record.pk),
    sk: usageSortKey(record.sk),
    identityId: record.pk,
    jobId: record.sk,

    rpid: record.rpid,
    username: record.username,

    sourceLanguages: splitLanguages(metadata.languages),
    resolvedLanguage: resolvedLanguage(record),
    targetLanguage: metadata.targetlanguage || undefined,
    mimeType: metadata.mimetype || undefined,

    piiRedaction: parseBoolean(metadata.enablepiiredaction),
    summaryRequested: parseBoolean(metadata.generatesummary),
    translationRequested: !!metadata.targetlanguage,

    bytesUploaded: record.uploadEvent?.object?.size,
    ...meteredUsage(record),

    status,
    failureReason: record.jobStatusUpdated?.detail.FailureReason,
    translationStatus: record.translationJob?.status,
    translationFailureReason: record.translationJob?.message,

    usageMonth: startedAt.slice(0, 7),
    startedAt,
    updatedAt: timestamp,
    ...(status && TERMINAL_STATUSES.includes(status)
      ? { completedAt: timestamp }
      : {}),
    deletedAt: record.deletedAt,
  };
};

/**
 * Records what a handler measured after the user deleted the job, when the
 * job's record refused it. AWS bills the work all the same. A job with no
 * usage record stays unrecorded. A failure is logged rather than thrown, so
 * the handler still removes what it wrote.
 */
export const recordUsageOfDeletedJob = async (
  identityId: string,
  jobId: string,
  usage: MeteredRecord & Pick<Transcription, "identifiedLanguage">,
) => {
  try {
    const recorded = await addToUsageRecord(
      usagePartitionKey(identityId),
      usageSortKey(jobId),
      {
        ...meteredUsage(usage),
        resolvedLanguage: usage.identifiedLanguage,
      },
    );
    if (!recorded) {
      console.log(`Recorded no usage for ${jobId}, which has no usage record`);
    }
  } catch (error) {
    console.error(`Failed to record the usage of deleted job ${jobId}`, error);
  }
};
