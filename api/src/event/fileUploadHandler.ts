import { HeadObjectCommand } from "@aws-sdk/client-s3";
import {
  BadRequestException,
  ConflictException,
  GetTranscriptionJobCommand,
  LanguageCode,
  PiiEntityType,
  RedactionOutput,
  RedactionType,
  StartTranscriptionJobCommand,
  type StartTranscriptionJobCommandInput,
  type StartTranscriptionJobResponse,
  TranscribeClient,
} from "@aws-sdk/client-transcribe";

import type { S3Event } from "aws-lambda";
import xray from "aws-xray-sdk";
import type { Transcription } from "model";

import { getRpid } from "../client/dmpClient";
import { getFeatureFlags } from "../client/featureFlagsClient";
import s3client from "../client/s3Client";
import { getUsageProfile } from "../repository/usageRepository";
import {
  getTranscription,
  jobAccepted,
  jobRejected,
  jobStarted,
  jobStatusUpdated,
} from "../service/transcriptionService";

const region = process.env.AWS_REGION || "ap-southeast-2";
const transcribeBucket = process.env.BUCKET_NAME || "transcriptions";
const uploadPattern = /^users\/([^/]+)\/([^/]+)\.upload$/;

const MISSING_PROFILE_REJECTION =
  "This upload couldn't be processed. Please reload the page and upload the file again. If the problem persists, contact eResearch support at eresearch@qut.edu.au.";

const transcribeClient = new TranscribeClient({ region });

xray.captureAWSv3Client(transcribeClient);
xray.captureAWSv3Client(s3client);

/** Transcribe refused to start the job, which retrying won't change. */
class StartRefused extends Error {}

/**
 * Starts the transcription, or finds it when an earlier delivery started it
 * and stopped before recording Transcribe's answer. Transcribe refuses a
 * second job with the same name, so starting twice can't transcribe twice.
 * Throws StartRefused only when Start itself refused the job; a failed lookup
 * of an existing job is left for the retry.
 */
const startTranscription = async (
  params: StartTranscriptionJobCommandInput,
): Promise<Pick<StartTranscriptionJobResponse, "TranscriptionJob">> => {
  try {
    return await transcribeClient.send(
      new StartTranscriptionJobCommand(params),
    );
  } catch (error) {
    if (error instanceof BadRequestException) {
      throw new StartRefused(error.message);
    }
    if (!(error instanceof ConflictException)) {
      throw error;
    }
  }
  const existing = await transcribeClient.send(
    new GetTranscriptionJobCommand({
      TranscriptionJobName: params.TranscriptionJobName,
    }),
  );
  if (!existing.TranscriptionJob) {
    throw new Error(
      `Transcribe has no job named ${params.TranscriptionJobName}`,
    );
  }
  return existing;
};

/**
 * Confirms the upload's RPID with the DMP, or gives the reason to refuse the
 * upload, which is shown to the user as the job's failure reason.
 */
const checkRpid = async (
  identityId: string,
  rpid: string | undefined,
): Promise<{ rpid: string } | { rejection: string }> => {
  if (!rpid) {
    return {
      rejection:
        "A Research Plan ID (RPID) is required to start a transcription.",
    };
  }
  try {
    if (await getRpid(identityId, rpid)) {
      return { rpid };
    }
    return {
      rejection: `The Research Plan ID (RPID) ${rpid} can't be used with QUT Transcribe. It must belong to an active plan in the Data Management Planner that you lead or supervise, or collaborate on with access to QUT Transcribe.`,
    };
  } catch (error) {
    console.error(`Failed to validate RPID ${rpid}`, error);
    return {
      rejection: `The Research Plan ID (RPID) ${rpid} could not be checked with the Data Management Planner. Please try again later.`,
    };
  }
};

export const handler = async (event: S3Event) => {
  // A failed read fails the invocation before any record is processed, and
  // Lambda retries the S3 event.
  const { rpid: rpidRequired, usageLog } = await getFeatureFlags();
  let uploadsCount = 0;
  let retryError: unknown;
  for (const record of event.Records) {
    try {
      // S3 encodes spaces as "+" and percent-encodes other characters; normalise both. https://stackoverflow.com/a/61869212
      const objectKey = decodeURIComponent(
        record.s3.object.key.replace(/\+/g, " "),
      );
      const bucketName = record.s3.bucket.name;
      const match = uploadPattern.exec(objectKey);

      if (!match) {
        console.error("Unexpected key: ", objectKey);
        continue;
      }

      const [, identityId, jobId] = match;

      const headResponse = await s3client.send(
        new HeadObjectCommand({
          Bucket: record.s3.bucket.name,
          Key: objectKey,
        }),
      );

      if (headResponse.Metadata === undefined) {
        continue;
      }

      const languages: string[] = headResponse.Metadata.languages.split(/,\s?/);
      const enablePiiRedaction: boolean = JSON.parse(
        headResponse.Metadata["enablePiiRedaction".toLowerCase()],
      );

      // The usage log names the uploader, but the key only gives their
      // identity id, so the frontend records their username with PUT /user
      // before it uploads.
      let username: string | undefined;
      if (usageLog) {
        try {
          username = (await getUsageProfile(identityId))?.username;
        } catch (error) {
          // A failed read isn't a missing profile, so the job is neither
          // started nor rejected. The invocation fails after the other
          // records, and Lambda retries the event.
          console.error(
            `Failed to read the usage profile of ${identityId}`,
            error,
          );
          retryError ??= error;
          continue;
        }
      }
      const check =
        usageLog && !username
          ? { rejection: MISSING_PROFILE_REJECTION }
          : rpidRequired
            ? await checkRpid(identityId, headResponse.Metadata.rpid)
            : { rpid: undefined };

      const languageParams = {
        ...(enablePiiRedaction
          ? {
              LanguageCode: LanguageCode.EN_US,
            }
          : languages.length > 1
            ? {
                IdentifyMultipleLanguages: true,
                LanguageOptions: languages.map(
                  (language) => language as LanguageCode,
                ),
              }
            : languages.length > 0
              ? {
                  LanguageCode: languages.at(0) as LanguageCode,
                }
              : {
                  IdentifyLanguage: true,
                }),
      };

      const piiParams = {
        ...(enablePiiRedaction
          ? {
              ContentRedaction: {
                RedactionOutput: RedactionOutput.REDACTED,
                RedactionType: RedactionType.PII,
                PiiEntityTypes: [PiiEntityType.ALL],
              },
            }
          : {}),
      };

      // Member must satisfy regular expression pattern: [a-zA-Z0-9-_.!*'()/]{1,1024}$, i.e. no colons or escaped colons
      const outputKey = `transcription/${identityId}/${jobId}.json`;
      const params = {
        TranscriptionJobName: `${identityId}_${jobId}`,
        ...languageParams,
        ...piiParams,
        Media: {
          MediaFileUri: `https://s3-${region}.amazonaws.com/${bucketName}/${objectKey}`,
        },
        OutputBucketName: transcribeBucket,
        OutputKey: outputKey,
        Settings: {
          ShowSpeakerLabels: true,
          ShowAlternatives: true,
          MaxAlternatives: 10,
          MaxSpeakerLabels: 10,
        },
      };
      // Each delivery of the upload's event writes its decision only if none
      // has been written, so the first decision stands and later deliveries
      // follow it.
      let recorded: boolean;
      try {
        recorded =
          "rejection" in check
            ? await jobRejected(
                identityId,
                jobId,
                record.s3,
                headResponse.Metadata,
                check.rejection,
                usageLog,
                username,
              )
            : await jobAccepted(
                identityId,
                jobId,
                outputKey,
                record.s3,
                headResponse.Metadata,
                usageLog,
                check.rpid,
                username,
              );
      } catch (error) {
        console.error(`Failed to record the decision on ${jobId}`, error);
        retryError ??= error;
        continue;
      }
      if (recorded && "rejection" in check) {
        continue;
      }
      if (!recorded) {
        let decided: Transcription | undefined;
        try {
          // The decision never changes once written, so this read can't race
          // another delivery's.
          decided = (await getTranscription(identityId, jobId, true)) as
            | Transcription
            | undefined;
        } catch (error) {
          console.error(`Failed to read the decision on ${jobId}`, error);
          retryError ??= error;
          continue;
        }
        // Records written before decisions were recorded are accepted if
        // Transcribe answered.
        const accepted = decided?.accepted ?? !!decided?.transcriptionResponse;
        if (
          !accepted ||
          decided?.transcriptionResponse ||
          decided?.jobStatusUpdated
        ) {
          console.log(
            `Ignored a repeated upload event for ${jobId}, which another delivery has handled`,
          );
          continue;
        }
        // Another delivery accepted the upload and stopped before Transcribe
        // answered, so this one starts it.
      }

      console.log("transcription params", params);
      let transcriptionResponse: Pick<
        StartTranscriptionJobResponse,
        "TranscriptionJob"
      >;
      try {
        transcriptionResponse = await startTranscription(params);
      } catch (error) {
        if (error instanceof StartRefused) {
          try {
            await jobStatusUpdated(identityId, jobId, {
              detail: {
                TranscriptionJobStatus: "FAILED",
                FailureReason: error.message,
              },
            });
          } catch (recordError) {
            console.error(`Failed to record why ${jobId} failed`, recordError);
            retryError ??= recordError;
          }
        } else {
          console.error(`Failed to start the transcription of ${jobId}`, error);
          retryError ??= error;
        }
        continue;
      }
      try {
        if (await jobStarted(identityId, jobId, transcriptionResponse)) {
          uploadsCount++;
        } else {
          // The API won't delete a job that has no status yet, so only a
          // repeated upload event racing a deletion gets here.
          console.error(
            `Started the transcription of ${jobId}, whose record has been deleted`,
          );
        }
      } catch (error) {
        // The retry finds the job by name and records it.
        console.error("Failed to save job details", error);
        retryError ??= error;
      }
    } catch (e) {
      // Every decision is recorded once and a repeated start is refused by
      // Transcribe, so retrying the event after an unexpected error, such as
      // a failed HeadObject, can't transcribe an upload twice.
      console.error(e);
      retryError ??= e;
    }
  }
  if (retryError) {
    throw retryError;
  }
  return `Processed ${uploadsCount} uploads`;
};
