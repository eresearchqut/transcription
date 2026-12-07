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
  /** The file type the browser reported. */
  mimeType?: string;
  /** The media format Transcribe detected, such as `mp3` or `mp4`. */
  mediaFormat?: string;

  piiRedaction: boolean;
  summaryRequested: boolean;
  translationRequested: boolean;

  bytesUploaded?: number;
  audioSeconds?: number;
  /**
   * The Bedrock model the summary asked, which prices its tokens. Absent when
   * the summary failed before the model was asked.
   */
  summaryModel?: string;
  summaryInputTokens?: number;
  summaryOutputTokens?: number;
  translationCharacters?: number;

  status?: TranscriptionJobStatus;
  failureReason?: string;
  summaryStatus?: string;
  /**
   * The error's name, or for a model that returned no text, why it stopped.
   * Error messages can quote what failed, such as the object key in an S3
   * denial, so they aren't kept.
   */
  summaryFailureReason?: string;
  translationStatus?: string;
  /**
   * The error's name, or a message of the handler's own. Messages from AWS,
   * including Translate's reason for a failed job, can name S3 objects, so
   * they aren't kept.
   */
  translationFailureReason?: string;
  translationStartedAt?: string;
  translationCompletedAt?: string;

  usageMonth: string;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
  expiredAt?: string;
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
