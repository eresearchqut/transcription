import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";

import type { S3Event } from "aws-lambda";
import xray from "aws-xray-sdk";
import type { Transcription } from "model";

import {
  BEDROCK_MODEL_ID,
  bedrockClientConfig,
  invokeModel,
  ModelReturnedNoText,
} from "../client/bedrockClient";
import s3Client from "../client/s3Client";
import {
  getTranscription,
  normaliseJobId,
  summaryFailed,
  summaryKey as updateSummaryKey,
} from "../service/transcriptionService";

const outputPattern = /^users\/([^/]+)\/([^/]+)$/;

const bedrockClient = new BedrockRuntimeClient(bedrockClientConfig);

const GENERATE_SUMMARY_PROMPT =
  process.env.GENERATE_SUMMARY_PROMPT ??
  "Summarise the following transcript in a single paragraph, under 100 words " +
    "relying strictly on the text provided.";
const NO_PREAMBLE_PROMPT =
  process.env.NO_PREAMBLE_PROMPT ??
  "Skip the preamble and go straight into the summary.";

if (process.env.NODE_ENV !== "test") {
  xray.captureAWSv3Client(s3Client);
}

// The usage log keeps no content or storage keys, and error messages can
// quote either: a parse error quotes the text it failed on, and an S3 denial
// names the object. Only the error's name is kept, except for a model that
// returned no text, whose message is ours.
const failureReason = (error: unknown) => {
  if (error instanceof ModelReturnedNoText) {
    return error.message;
  }
  return error instanceof Error ? error.name : "Error";
};

const recordFailure = async (
  identityId: string,
  jobId: string,
  error: unknown,
  modelId?: string,
) => {
  try {
    await summaryFailed(identityId, jobId, failureReason(error), modelId);
  } catch (recordError) {
    console.error(
      `Failed to record why the summary of ${jobId} failed`,
      recordError,
    );
  }
};

export const handler = async (event: S3Event) => {
  const promises = [];
  let summaryCount = 0;
  for (const record of event.Records) {
    const key = decodeURIComponent(record.s3.object.key);
    const bucketName = record.s3.bucket.name;

    // users/{identityId}/{fileName}
    const match = key.match(outputPattern);
    if (!match) {
      console.error("Unexpected key: ", key);
      continue;
    }
    const [, identityId, fileName] = match;
    const summaryKey = `users/${identityId}/summary/${normaliseJobId(fileName.split(".")[0])}`;

    const jobId = normaliseJobId(fileName.split(".")[0]);
    promises.push(
      getTranscription(identityId, jobId)
        .then((transcriptionRecord) => {
          return transcriptionRecord as Transcription;
        })
        .then(
          ({ metadata: { generatesummary: generateSummary } }: Transcription) =>
            JSON.parse(generateSummary?.toLowerCase()),
        )
        .then(async (generateSummary: boolean) => {
          if (generateSummary) {
            summaryCount += 1;
            let modelId: string | undefined;
            return s3Client
              .send(new GetObjectCommand({ Bucket: bucketName, Key: key }))
              .then((result) => result.Body?.transformToString())
              .then(
                (rawTranscription) =>
                  rawTranscription && JSON.parse(rawTranscription),
              )
              .then(
                (transcription) =>
                  transcription?.results.transcripts.at(0)?.transcript,
              )
              .then((transcript: string) => {
                modelId = BEDROCK_MODEL_ID;
                return invokeModel(
                  bedrockClient,
                  `${GENERATE_SUMMARY_PROMPT} <transcript>${transcript}</transcript> ${NO_PREAMBLE_PROMPT}`,
                  modelId,
                );
              })
              .then(async ({ text, usage }) => {
                await s3Client.send(
                  new PutObjectCommand({
                    Bucket: bucketName,
                    Key: summaryKey,
                    Body: text,
                  }),
                );
                return updateSummaryKey(
                  identityId,
                  jobId,
                  summaryKey,
                  BEDROCK_MODEL_ID,
                  usage,
                );
              })
              .catch(async (error) => {
                // Lambda retries the invocation, and the retry's outcome
                // replaces this one.
                await recordFailure(identityId, jobId, error, modelId);
                throw error;
              });
          } else {
            return Promise.resolve({});
          }
        }),
    );
  }

  await Promise.all(promises);
  return `Processed ${event.Records.length} uploads, generated ${summaryCount} summaries.`;
};
