import {
  GetTranscriptionJobCommand,
  TranscribeClient,
  type TranscriptionJob,
} from "@aws-sdk/client-transcribe";

import xray from "aws-xray-sdk";

import {
  jobStatusUpdated,
  mediaFormat as updateMediaFormat,
} from "../service/transcriptionService";

const region = process.env.AWS_REGION || "ap-southeast-2";

const transcribeClient = new TranscribeClient({ region });

if (process.env.NODE_ENV !== "test") {
  xray.captureAWSv3Client(transcribeClient);
}

// The state change event doesn't name the format, so it is read from the job.
const detectedMediaFormat = async (transcriptionJobName: string) => {
  try {
    const { TranscriptionJob: job } = await transcribeClient.send(
      new GetTranscriptionJobCommand({
        TranscriptionJobName: transcriptionJobName,
      }),
    );
    return job?.MediaFormat;
  } catch (e) {
    console.error(
      `Failed to read the media format of ${transcriptionJobName} because: ${e}`,
      e,
    );
    return undefined;
  }
};

export const handler = async (event: { detail?: TranscriptionJob }) => {
  const transcriptionJobName = event?.detail?.TranscriptionJobName;
  if (transcriptionJobName === undefined) {
    console.error({ event });
    return;
  }

  const [identityId, jobId] = transcriptionJobName.split("_");
  if (identityId === undefined || jobId === undefined) {
    console.error({ identityId, jobId });
    return;
  }
  // The status is written first, so a slow or failed read of the format can't
  // hold it up.
  await jobStatusUpdated(identityId, jobId, event);
  const mediaFormat = await detectedMediaFormat(transcriptionJobName);
  if (mediaFormat) {
    await updateMediaFormat(identityId, jobId, mediaFormat);
  }
  return "Transcription job status updated";
};
