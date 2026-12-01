import type { StartTranscriptionJobResponse } from "@aws-sdk/client-transcribe";

import {
  createResource,
  getResource,
  getResources,
  updateResource,
  updateResources,
} from "../repository/repository";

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
  updateResources(identityId, normaliseJobId(jobId), {
    downloadKey,
    audioSeconds,
    identifiedLanguage,
  });

export const summaryKey = (
  identityId: string,
  jobId: string,
  summaryKey: string,
  summaryUsage?: { inputTokens?: number; outputTokens?: number },
) =>
  updateResources(identityId, normaliseJobId(jobId), {
    summaryKey,
    summaryUsage,
  });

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
  updateResources(identityId, normaliseJobId(jobId), {
    translationJob,
    translationCharacters,
  });

export const getTranscriptions = (identityId: string) =>
  getResources(identityId);

export const getTranscription = (
  identityId: string,
  jobId: string,
  consistentRead = false,
) => getResource(identityId, jobId, consistentRead);
