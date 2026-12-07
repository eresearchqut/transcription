import {
  GetTranscriptionJobCommand,
  TranscribeClient,
  type TranscriptionJob,
} from "@aws-sdk/client-transcribe";

import { mockClient } from "aws-sdk-client-mock";
import type { Transcription } from "model";

import { handler } from "../../src/event/transcriptionJobStateChangeHandler";
import { getResource } from "../../src/repository/repository";
import jobStateChangeEvent from "./jobStateChangeEvent.json";

const IDENTITY_ID = "76c65a59-1c57-489b-be96-020ceaa9675a";

const completed = (jobId: string) => ({
  detail: {
    TranscriptionJobName: `${IDENTITY_ID}_${jobId}`,
    TranscriptionJobStatus: "COMPLETED",
  } as TranscriptionJob,
});

const transcribeClientMock = mockClient(TranscribeClient);

beforeEach(() => {
  transcribeClientMock.reset();
  transcribeClientMock.on(GetTranscriptionJobCommand).resolves({});
});

describe("config", () => {
  it("start job after file upload", async () => {
    expect(
      await handler(jobStateChangeEvent as { detail?: TranscriptionJob }),
    ).toEqual("Transcription job status updated");
  });
});

describe("transcriptionJobStateChangeHandler", () => {
  it("records the media format Transcribe detected", async () => {
    const jobId = "6b1f0c2e-5d3a-4e8b-9c7f-1a2b3c4d5e6f";
    transcribeClientMock
      .on(GetTranscriptionJobCommand, {
        TranscriptionJobName: `${IDENTITY_ID}_${jobId}`,
      })
      .resolves({ TranscriptionJob: { MediaFormat: "mp4" } });

    await handler(completed(jobId));

    const record = (await getResource(IDENTITY_ID, jobId)) as Transcription;
    expect(record.mediaFormat).toEqual("mp4");
    expect(record.jobStatusUpdated?.detail.TranscriptionJobStatus).toEqual(
      "COMPLETED",
    );
  });

  it("records the status when the job can't be read", async () => {
    const jobId = "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b";
    transcribeClientMock
      .on(GetTranscriptionJobCommand)
      .rejects(new Error("ThrottlingException"));

    await handler(completed(jobId));

    const record = (await getResource(IDENTITY_ID, jobId)) as Transcription;
    expect(record.mediaFormat).toBeUndefined();
    expect(record.jobStatusUpdated?.detail.TranscriptionJobStatus).toEqual(
      "COMPLETED",
    );
  });
});
