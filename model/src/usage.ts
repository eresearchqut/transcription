import type { TranscriptionJobStatus } from "./transcription";

export interface UsageRecord {
  /** `USER#{identityId}` */
  pk: string;
  /** `JOB#{jobId}` */
  sk: string;
  identityId: string;
  jobId: string;

  /**
   * The RPID the DMP confirmed at upload, which keys `byRpid`. Absent when the
   * upload was rejected or the `rpid` flag was off.
   */
  rpid?: string;
  /**
   * The uploader's QUT username, from their usage profile. Absent when the
   * upload was rejected for having no profile.
   */
  username?: string;

  sourceLanguages?: string[];
  /**
   * The language Transcribe identified, or the one the job was started with.
   * For a multi-language job this is the language spoken for longest.
   */
  resolvedLanguage?: string;
  targetLanguage?: string;
  mimeType?: string;

  piiRedaction: boolean;
  summaryRequested: boolean;
  translationRequested: boolean;

  bytesUploaded?: number;
  audioSeconds?: number;
  summaryInputTokens?: number;
  summaryOutputTokens?: number;
  translationCharacters?: number;

  status?: TranscriptionJobStatus;
  failureReason?: string;
  translationStatus?: string;
  translationFailureReason?: string;

  usageMonth: string;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  /** When DynamoDB removed the job's record after it expired. */
  expiredAt?: string;
  /** When the user deleted the job, which the usage record outlives. */
  deletedAt?: string;
}

export const USAGE_PK_PREFIX = "USER#";
export const USAGE_SK_PREFIX = "JOB#";

export const usagePartitionKey = (identityId: string) =>
  `${USAGE_PK_PREFIX}${identityId}`;

export const usageSortKey = (jobId: string) => `${USAGE_SK_PREFIX}${jobId}`;

export const USAGE_PROFILE_SK = "PROFILE";

/**
 * The QUT username of an identity id, which the S3 keys the upload handler
 * reads don't include. `PUT /user` writes it from the caller's ID token while
 * the usage log is on, and the frontend calls it before each batch of uploads.
 */
export interface UsageProfile {
  /** `USER#{identityId}` */
  pk: string;
  sk: typeof USAGE_PROFILE_SK;
  identityId: string;
  /** The `custom:uid` claim. */
  username: string;
  updatedAt: string;
}
