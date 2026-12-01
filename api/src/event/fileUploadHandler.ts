import { HeadObjectCommand } from "@aws-sdk/client-s3";
import {
  LanguageCode,
  PiiEntityType,
  RedactionOutput,
  RedactionType,
  StartTranscriptionJobCommand,
  TranscribeClient,
} from "@aws-sdk/client-transcribe";

import type { S3Event } from "aws-lambda";
import xray from "aws-xray-sdk";

import { getRpid } from "../client/dmpClient";
import { getFeatureFlags } from "../client/featureFlagsClient";
import s3client from "../client/s3Client";
import { getUsageProfile } from "../repository/usageRepository";
import { jobRejected, jobStarted } from "../service/transcriptionService";

const region = process.env.AWS_REGION || "ap-southeast-2";
const transcribeBucket = process.env.BUCKET_NAME || "transcriptions";
const uploadPattern = /^users\/([^/]+)\/([^/]+)\.upload$/;

const MISSING_PROFILE_REJECTION =
  "This upload couldn't be processed. Please reload the page and upload the file again. If the problem persists, contact eResearch support at eresearch@qut.edu.au.";

const transcribeClient = new TranscribeClient({ region });

xray.captureAWSv3Client(transcribeClient);
xray.captureAWSv3Client(s3client);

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
  // Read before the loop, whose errors are logged and skipped, so a failed
  // read fails the invocation and Lambda retries the S3 event.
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
      if ("rejection" in check) {
        const recorded = await jobRejected(
          identityId,
          jobId,
          record.s3,
          headResponse.Metadata,
          check.rejection,
          usageLog,
          username,
        );
        if (!recorded) {
          console.log(
            `Ignored a repeated upload event for ${jobId}, which already has a record`,
          );
        }
        continue;
      }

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
      console.log("transcription params", params);
      const transcriptionResponse = await transcribeClient.send(
        new StartTranscriptionJobCommand(params),
      );
      try {
        await jobStarted(
          identityId,
          jobId,
          outputKey,
          record.s3,
          transcriptionResponse,
          headResponse.Metadata,
          usageLog,
          check.rpid,
          username,
        ).then(() => uploadsCount++);
      } catch (error) {
        console.error("Failed to save job details", error);
      }
    } catch (e) {
      console.error(e);
    }
  }
  if (retryError) {
    throw retryError;
  }
  return `Processed ${uploadsCount} uploads`;
};
