import type { TranscriptionJob } from "@aws-sdk/client-transcribe";

import { handler } from "../../src/event/transcriptionJobStateChangeHandler";
import { getResource, putResource } from "../../src/repository/repository";
import jobStateChangeEvent from "./jobStateChangeEvent.json";

const IDENTITY_ID = "76c65a59-1c57-489b-be96-020ceaa9675a";
const JOB_ID = "0f862d49-def3-405e-9df3-22c520d87ca2";

const event = {
  ...jobStateChangeEvent,
  detail: {
    ...jobStateChangeEvent.detail,
    TranscriptionJobName: `${IDENTITY_ID}_${JOB_ID}`,
  },
} as { detail?: TranscriptionJob };

describe("transcriptionJobStateChangeHandler", () => {
  it("records the job's status", async () => {
    await putResource(IDENTITY_ID, JOB_ID, { metadata: {} });

    expect(await handler(event)).toEqual("Transcription job status updated");

    expect(await getResource(IDENTITY_ID, JOB_ID)).toEqual(
      expect.objectContaining({ jobStatusUpdated: event }),
    );
  });

  it("doesn't recreate the record of a deleted job", async () => {
    expect(await handler(event)).toEqual("Transcription job deleted");

    expect(await getResource(IDENTITY_ID, JOB_ID)).toBeUndefined();
  });
});
