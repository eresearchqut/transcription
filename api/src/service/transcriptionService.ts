import type {
  StartTranscriptionJobResponse,
  TranscriptionJob,
} from "@aws-sdk/client-transcribe";

import {
  createResource,
  deleteResource,
  getResource,
  getResources,
  markResourceDeleted,
  updateResource,
  updateResources,
} from "../repository/repository";
import { recordUsageOfDeletedJob } from "./usageService";

export const normaliseJobId = (jobId: string): string =>
  jobId.split("redacted-").at(-1) ?? jobId;

/**
 * Records that the upload was accepted, before its transcription starts, so
 * that every delivery of the upload's event follows the same decision.
 * Resolves false, leaving the record alone, when another delivery has already
 * accepted or rejected the upload.
 */
export const jobAccepted = (
  identityId: string,
  jobId: string,
  outputKey: string,
  uploadEvent: Record<string, unknown>,
  metadata: Record<string, unknown>,
  usageLogged: boolean,
  rpid?: string,
  username?: string,
) =>
  createResource(identityId, jobId, {
    accepted: true,
    outputKey,
    uploadEvent: JSON.parse(JSON.stringify(uploadEvent)),
    metadata: JSON.parse(JSON.stringify(metadata)),
    rpid,
    username,
    usageLogged,
    startedAt: new Date().toISOString(),
  });

/**
 * Adds Transcribe's answer to an accepted job. The handler for the job's
 * status can write first, so this adds to the record and keeps what it wrote.
 * Resolves false when the job has been deleted.
 */
export const jobStarted = (
  identityId: string,
  jobId: string,
  transcriptionResponse: Pick<
    StartTranscriptionJobResponse,
    "TranscriptionJob"
  >,
) =>
  updateResources(identityId, jobId, {
    transcriptionResponse: JSON.parse(JSON.stringify(transcriptionResponse)),
  });

/**
 * Records a job that never started. Resolves false, leaving the record alone,
 * when another delivery of the upload's event has already accepted or
 * rejected the upload.
 */
export const jobRejected = (
  identityId: string,
  jobId: string,
  uploadEvent: Record<string, unknown>,
  metadata: Record<string, unknown>,
  failureReason: string,
  usageLogged: boolean,
  username?: string,
) =>
  createResource(identityId, jobId, {
    accepted: false,
    uploadEvent: JSON.parse(JSON.stringify(uploadEvent)),
    metadata: JSON.parse(JSON.stringify(metadata)),
    jobStatusUpdated: {
      detail: {
        TranscriptionJobStatus: "FAILED",
        FailureReason: failureReason,
      },
    },
    username,
    usageLogged,
    startedAt: new Date().toISOString(),
  });

const withUsageOfDeletedJob = async (
  identityId: string,
  jobId: string,
  usage: Parameters<typeof recordUsageOfDeletedJob>[2],
  update: Promise<boolean>,
) => {
  if (await update) {
    return true;
  }
  await recordUsageOfDeletedJob(identityId, normaliseJobId(jobId), usage);
  return false;
};

// The updates below resolve false, without writing, when the job has been
// deleted, or is being deleted, so the handler can remove what it wrote. The
// usage they carry goes straight to the job's usage record instead.

export const jobStatusUpdated = (
  identityId: string,
  jobId: string,
  jobStatusUpdated: Record<string, unknown>,
) =>
  updateResource(
    identityId,
    normaliseJobId(jobId),
    "jobStatusUpdated",
    JSON.parse(JSON.stringify(jobStatusUpdated)),
  );

export const downloadKey = (
  identityId: string,
  jobId: string,
  downloadKey: string,
  audioSeconds?: number,
  identifiedLanguage?: string,
) =>
  withUsageOfDeletedJob(
    identityId,
    jobId,
    { audioSeconds, identifiedLanguage },
    updateResources(identityId, normaliseJobId(jobId), {
      downloadKey,
      audioSeconds,
      identifiedLanguage,
    }),
  );

export const summaryKey = (
  identityId: string,
  jobId: string,
  summaryKey: string,
  summaryUsage?: { inputTokens?: number; outputTokens?: number },
) =>
  withUsageOfDeletedJob(
    identityId,
    jobId,
    { summaryUsage },
    updateResources(identityId, normaliseJobId(jobId), {
      summaryKey,
      summaryUsage,
    }),
  );

export const translationKey = (
  identityId: string,
  jobId: string,
  translationKey: string,
) =>
  updateResource(
    identityId,
    normaliseJobId(jobId),
    "translationKey",
    translationKey,
  );

export const translationJob = (
  identityId: string,
  jobId: string,
  translationJob: { jobId: string; status: string; message?: string },
  translationCharacters?: number,
) =>
  withUsageOfDeletedJob(
    identityId,
    jobId,
    { translationCharacters },
    updateResources(identityId, normaliseJobId(jobId), {
      translationJob,
      translationCharacters,
    }),
  );

/**
 * Marks the job deleted, so its handlers stop adding to it. A status read from
 * Transcribe, given when the record hasn't caught up with it, is recorded too,
 * so the usage record ends with it. Resolves false when the job has no record.
 */
export const jobDeletionStarted = (
  identityId: string,
  jobId: string,
  transcriptionJob?: TranscriptionJob,
) =>
  markResourceDeleted(
    identityId,
    jobId,
    transcriptionJob
      ? {
          jobStatusUpdated: {
            detail: JSON.parse(
              JSON.stringify({
                TranscriptionJobName: transcriptionJob.TranscriptionJobName,
                TranscriptionJobStatus: transcriptionJob.TranscriptionJobStatus,
                FailureReason: transcriptionJob.FailureReason,
              }),
            ),
          },
          // The usage record takes the job's completion time from this.
          date: (transcriptionJob.CompletionTime ?? new Date()).toISOString(),
        }
      : {},
  );

export const jobDeleted = (identityId: string, jobId: string) =>
  deleteResource(identityId, jobId);

export const getTranscriptions = (identityId: string) =>
  getResources(identityId);

export const getTranscription = (
  identityId: string,
  jobId: string,
  consistentRead = false,
) => getResource(identityId, jobId, consistentRead);
