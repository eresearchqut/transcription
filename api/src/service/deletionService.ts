import {
  BadRequestException,
  DeleteTranscriptionJobCommand,
  GetTranscriptionJobCommand,
  NotFoundException,
  TranscribeClient,
  TranscriptionJobStatus,
} from "@aws-sdk/client-transcribe";

import xray from "aws-xray-sdk";
import { mapTranscriptionStatus, type Transcription } from "model";

import s3Client, { deleteObjects, deletePrefixes } from "../client/s3Client";
import { jobObjectKeys, translationPrefixes } from "../util/jobObjects";
import {
  getTranscription,
  jobDeleted,
  jobDeletionStarted,
} from "./transcriptionService";

const region = process.env.AWS_REGION || "ap-southeast-2";
const transcribeBucket = process.env.BUCKET_NAME || "transcriptions";

const transcribeClient = new TranscribeClient({ region });

if (process.env.NODE_ENV !== "test") {
  xray.captureAWSv3Client(s3Client);
  xray.captureAWSv3Client(transcribeClient);
}

const RUNNING_STATUSES: (TranscriptionJobStatus | undefined)[] = [
  TranscriptionJobStatus.QUEUED,
  TranscriptionJobStatus.IN_PROGRESS,
];

const FINISHED_STATUSES: (string | undefined)[] = [
  TranscriptionJobStatus.COMPLETED,
  TranscriptionJobStatus.FAILED,
];

export type DeletionResult = "deleted" | "notFound" | "inProgress";

/**
 * Transcribe answers a request for a job that doesn't exist with a
 * BadRequestException saying so. MiniStack answers with NotFoundException.
 */
const isMissingJob = (error: unknown) =>
  error instanceof NotFoundException ||
  (error instanceof BadRequestException &&
    /couldn't be found/i.test(error.message));

const getTranscriptionJob = (transcriptionJobName: string) =>
  transcribeClient
    .send(
      new GetTranscriptionJobCommand({
        TranscriptionJobName: transcriptionJobName,
      }),
    )
    .then(({ TranscriptionJob }) => TranscriptionJob)
    .catch((error) => {
      if (isMissingJob(error)) {
        return undefined;
      }
      throw error;
    });

/**
 * Resolves true once the job is gone, including when it already was, or
 * false, deleting nothing, while Transcribe is still working on it.
 */
const deleteTranscriptionJob = async (transcriptionJobName: string) => {
  try {
    await transcribeClient.send(
      new DeleteTranscriptionJobCommand({
        TranscriptionJobName: transcriptionJobName,
      }),
    );
    return true;
  } catch (error) {
    if (isMissingJob(error)) {
      return true;
    }
    if (!(error instanceof BadRequestException)) {
      throw error;
    }
    // Transcribe refuses a running job with the same exception as an invalid
    // request, so its status tells them apart.
    const transcriptionJob = await getTranscriptionJob(transcriptionJobName);
    if (!transcriptionJob) {
      return true;
    }
    if (RUNNING_STATUSES.includes(transcriptionJob.TranscriptionJobStatus)) {
      return false;
    }
    throw error;
  }
};

/**
 * Deletes everything the job created, finishing a deletion that failed
 * partway. Refuses while Transcribe is working on the job, because Transcribe
 * won't delete a running job and would write the transcript afterwards. Once
 * the job is marked deleted, the handlers that follow Transcribe stop adding
 * to it and remove what they write.
 */
export const deleteTranscription = async (
  identityId: string,
  jobId: string,
): Promise<DeletionResult> => {
  const record = (await getTranscription(identityId, jobId)) as
    | Transcription
    | undefined;
  if (!record) {
    return "notFound";
  }
  // A record with no status yet belongs to an upload whose job is starting.
  const status = mapTranscriptionStatus(record);
  if (!status) {
    return "inProgress";
  }
  const transcriptionJobName = `${identityId}_${jobId}`;
  // Transcribe may have finished before its status reached the record. The
  // job is about to go, so read the status first for the usage record.
  const liveJob = FINISHED_STATUSES.includes(status)
    ? undefined
    : await getTranscriptionJob(transcriptionJobName);
  if (RUNNING_STATUSES.includes(liveJob?.TranscriptionJobStatus)) {
    return "inProgress";
  }
  if (!(await deleteTranscriptionJob(transcriptionJobName))) {
    return "inProgress";
  }

  await jobDeletionStarted(identityId, jobId, liveJob);
  await deleteObjects(transcribeBucket, jobObjectKeys(identityId, jobId));
  await deletePrefixes(
    transcribeBucket,
    translationPrefixes(identityId, jobId),
  );
  await jobDeleted(identityId, jobId);
  return "deleted";
};
