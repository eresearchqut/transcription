process.env.AWS_XRAY_SDK_ENABLED = "false";
process.env.AWS_XRAY_CONTEXT_MISSING = "IGNORE_ERROR";

import {
  DeleteObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  BadRequestException,
  DeleteTranscriptionJobCommand,
  GetTranscriptionJobCommand,
  NotFoundException,
  TranscribeClient,
} from "@aws-sdk/client-transcribe";

import { mockClient } from "aws-sdk-client-mock";
import "aws-sdk-client-mock-jest";
import request from "supertest";

import api from "../../src/api/api";
import { getResource, putResource } from "../../src/repository/repository";
import { jobAccepted } from "../../src/service/transcriptionService";

const bucket = process.env.BUCKET_NAME || "transcriptions";

const IDENTITY_ID = "76c65a59-1c57-489b-be96-020ceaa9675a";
const OTHER_IDENTITY_ID = "1f0e3c2b-6a5d-4e8f-9b7c-0d1e2f3a4b5c";
const JOB_ID = "2e9b38b5-1df0-4841-8308-f174fb88aac7";
const JOB_NAME = `${IDENTITY_ID}_${JOB_ID}`;

const authorizationHeader = (claims: Record<string, unknown>): string => {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64");
  return `Bearer header.${payload}.signature`;
};

const deleteJob = () =>
  request(api)
    .delete(`/transcription/${JOB_ID}`)
    .set(
      "Authorization",
      authorizationHeader({ "custom:qutIdentityId": IDENTITY_ID }),
    );

const completed = {
  metadata: { filename: "interview.mp3" },
  jobStatusUpdated: { detail: { TranscriptionJobStatus: "COMPLETED" } },
};

const transcribing = {
  metadata: { filename: "interview.mp3" },
  transcriptionResponse: {
    TranscriptionJob: { TranscriptionJobStatus: "IN_PROGRESS" },
  },
};

const transcribeJob = (TranscriptionJobStatus: string) => ({
  TranscriptionJob: { TranscriptionJobName: JOB_NAME, TranscriptionJobStatus },
});

const badRequest = (message: string) =>
  new BadRequestException({ message, $metadata: { httpStatusCode: 400 } });

// What Transcribe answers, to both Get and Delete, for a job that doesn't
// exist.
const jobNotFound = () =>
  badRequest(
    "The requested job couldn't be found. Check the job name and try your request again.",
  );

// What MiniStack answers to Get for a job that doesn't exist.
const miniStackJobNotFound = () =>
  new NotFoundException({
    message: "The requested job couldn't be found.",
    $metadata: { httpStatusCode: 404 },
  });

describe("DELETE /transcription/:jobId", () => {
  const s3Mock = mockClient(S3Client);
  const transcribeMock = mockClient(TranscribeClient);

  const deletedKeys = () =>
    s3Mock.commandCalls(DeleteObjectCommand).map(({ args }) => {
      expect(args[0].input.Bucket).toEqual(bucket);
      return args[0].input.Key;
    });

  beforeEach(() => {
    s3Mock.reset();
    transcribeMock.reset();
    s3Mock.on(ListObjectsV2Command).resolves({});
    s3Mock.on(DeleteObjectCommand).resolves({});
    transcribeMock
      .on(GetTranscriptionJobCommand)
      .resolves(transcribeJob("COMPLETED"));
    transcribeMock.on(DeleteTranscriptionJobCommand).resolves({});
  });

  it("deletes the job's record, its Transcribe job and every object it created", async () => {
    await putResource(IDENTITY_ID, JOB_ID, completed);
    const translationObjects = {
      [`users/${IDENTITY_ID}/translations/${JOB_ID}/`]: [
        `users/${IDENTITY_ID}/translations/${JOB_ID}/es`,
      ],
      [`translations/input/${IDENTITY_ID}/${JOB_ID}/`]: [
        `translations/input/${IDENTITY_ID}/${JOB_ID}/source.xlf`,
      ],
      [`translations/output/${IDENTITY_ID}/${JOB_ID}/`]: [
        `translations/output/${IDENTITY_ID}/${JOB_ID}/123-TranslateText-tjid/es.source.xlf`,
        `translations/output/${IDENTITY_ID}/${JOB_ID}/123-TranslateText-tjid/details/es.auxiliary-translation-details.json`,
      ],
    };
    for (const [prefix, keys] of Object.entries(translationObjects)) {
      s3Mock
        .on(ListObjectsV2Command, { Bucket: bucket, Prefix: prefix })
        .resolves({ Contents: keys.map((Key) => ({ Key })) });
    }

    const response = await deleteJob();

    expect(response.status).toBe(204);
    expect(transcribeMock).toHaveReceivedCommandWith(
      DeleteTranscriptionJobCommand,
      { TranscriptionJobName: JOB_NAME },
    );
    expect(deletedKeys().sort()).toEqual(
      [
        `users/${IDENTITY_ID}/${JOB_ID}.upload`,
        `users/${IDENTITY_ID}/${JOB_ID}.json`,
        `users/${IDENTITY_ID}/redacted-${JOB_ID}.json`,
        `users/${IDENTITY_ID}/summary/${JOB_ID}`,
        `transcription/${IDENTITY_ID}/${JOB_ID}.json`,
        `transcription/${IDENTITY_ID}/redacted-${JOB_ID}.json`,
        ...Object.values(translationObjects).flat(),
      ].sort(),
    );
    expect(await getResource(IDENTITY_ID, JOB_ID)).toBeUndefined();
  });

  it("deletes nothing, and is not found, for a job the caller doesn't own", async () => {
    await putResource(OTHER_IDENTITY_ID, JOB_ID, completed);

    const response = await deleteJob();

    expect(response.status).toBe(404);
    expect(transcribeMock).not.toHaveReceivedCommand(
      DeleteTranscriptionJobCommand,
    );
    expect(s3Mock).not.toHaveReceivedAnyCommand();
    expect(await getResource(OTHER_IDENTITY_ID, JOB_ID)).toBeDefined();
  });

  it("refuses to delete a job while Transcribe is working on it", async () => {
    await putResource(IDENTITY_ID, JOB_ID, transcribing);
    transcribeMock
      .on(GetTranscriptionJobCommand)
      .resolves(transcribeJob("IN_PROGRESS"));

    const response = await deleteJob();

    expect(response.status).toBe(409);
    expect(transcribeMock).not.toHaveReceivedCommand(
      DeleteTranscriptionJobCommand,
    );
    expect(s3Mock).not.toHaveReceivedAnyCommand();
    expect(await getResource(IDENTITY_ID, JOB_ID)).not.toHaveProperty(
      "deletedAt",
    );
  });

  it("refuses to delete an accepted upload whose Transcribe job hasn't started, without asking Transcribe", async () => {
    await jobAccepted(
      IDENTITY_ID,
      JOB_ID,
      `transcription/${IDENTITY_ID}/${JOB_ID}.json`,
      {},
      { filename: "interview.mp3" },
      true,
    );

    const response = await deleteJob();

    expect(response.status).toBe(409);
    expect(transcribeMock).not.toHaveReceivedAnyCommand();
    expect(s3Mock).not.toHaveReceivedAnyCommand();
  });

  it("refuses to delete a job whose record is finished but Transcribe still refuses", async () => {
    await putResource(IDENTITY_ID, JOB_ID, completed);
    transcribeMock
      .on(DeleteTranscriptionJobCommand)
      .rejects(badRequest("The job is in a non-terminal state."));
    transcribeMock
      .on(GetTranscriptionJobCommand)
      .resolves(transcribeJob("IN_PROGRESS"));

    const response = await deleteJob();

    expect(response.status).toBe(409);
    expect(s3Mock).not.toHaveReceivedAnyCommand();
    expect(await getResource(IDENTITY_ID, JOB_ID)).not.toHaveProperty(
      "deletedAt",
    );
  });

  it.each([
    {
      TranscriptionJobStatus: "COMPLETED",
      FailureReason: undefined,
    },
    {
      TranscriptionJobStatus: "FAILED",
      FailureReason: "The media file couldn't be read.",
    },
  ])("records the $TranscriptionJobStatus status Transcribe finished with when the record hasn't caught up", async (finished) => {
    const completionTime = new Date("2026-12-01T02:03:04.000Z");
    await putResource(IDENTITY_ID, JOB_ID, transcribing);
    transcribeMock.on(GetTranscriptionJobCommand).resolves({
      TranscriptionJob: {
        TranscriptionJobName: JOB_NAME,
        ...finished,
        CompletionTime: completionTime,
      } as never,
    });
    // Stops the deletion after the job is marked deleted, to read the mark.
    s3Mock.on(ListObjectsV2Command).rejects(new Error("SlowDown"));

    expect((await deleteJob()).status).toBe(500);

    expect(await getResource(IDENTITY_ID, JOB_ID)).toEqual(
      expect.objectContaining({
        deletedAt: expect.any(String),
        date: completionTime.toISOString(),
        jobStatusUpdated: {
          detail: {
            TranscriptionJobName: JOB_NAME,
            ...(finished.FailureReason
              ? finished
              : { TranscriptionJobStatus: finished.TranscriptionJobStatus }),
          },
        },
      }),
    );
  });

  it("deletes a job that Transcribe finished before its status was recorded", async () => {
    await putResource(IDENTITY_ID, JOB_ID, transcribing);

    const response = await deleteJob();

    expect(response.status).toBe(204);
    expect(await getResource(IDENTITY_ID, JOB_ID)).toBeUndefined();
  });

  it.each([
    { name: "a BadRequestException, as Transcribe does", error: jobNotFound },
    { name: "a NotFoundException", error: miniStackJobNotFound },
  ])("deletes a rejected upload, which has no Transcribe job, when Transcribe answers with $name", async ({
    error,
  }) => {
    await putResource(IDENTITY_ID, JOB_ID, {
      metadata: { filename: "interview.mp3" },
      jobStatusUpdated: {
        detail: {
          TranscriptionJobStatus: "FAILED",
          FailureReason: "A Research Plan ID (RPID) is required.",
        },
      },
    });
    transcribeMock.on(DeleteTranscriptionJobCommand).rejects(error());
    transcribeMock.on(GetTranscriptionJobCommand).rejects(error());

    const response = await deleteJob();

    expect(response.status).toBe(204);
    expect(deletedKeys()).toContain(`users/${IDENTITY_ID}/${JOB_ID}.upload`);
    expect(await getResource(IDENTITY_ID, JOB_ID)).toBeUndefined();
  });

  it("fails, deleting nothing, when Transcribe rejects the deletion for another reason", async () => {
    await putResource(IDENTITY_ID, JOB_ID, completed);
    transcribeMock
      .on(DeleteTranscriptionJobCommand)
      .rejects(badRequest("1 validation error detected"));

    const response = await deleteJob();

    expect(response.status).toBe(500);
    expect(s3Mock).not.toHaveReceivedAnyCommand();
    expect(await getResource(IDENTITY_ID, JOB_ID)).not.toHaveProperty(
      "deletedAt",
    );
  });

  it("finishes a deletion that failed partway when it is retried", async () => {
    await putResource(IDENTITY_ID, JOB_ID, completed);
    const summaryKey = `users/${IDENTITY_ID}/summary/${JOB_ID}`;
    s3Mock
      .on(DeleteObjectCommand, { Key: summaryKey })
      .rejectsOnce(new Error("SlowDown"))
      .resolves({});

    expect((await deleteJob()).status).toBe(500);
    expect(await getResource(IDENTITY_ID, JOB_ID)).toHaveProperty("deletedAt");

    // The first attempt deleted the Transcribe job, and some of the objects.
    transcribeMock.on(DeleteTranscriptionJobCommand).rejects(jobNotFound());
    transcribeMock.on(GetTranscriptionJobCommand).rejects(jobNotFound());

    expect((await deleteJob()).status).toBe(204);
    expect(deletedKeys().filter((key) => key === summaryKey)).toHaveLength(2);
    expect(await getResource(IDENTITY_ID, JOB_ID)).toBeUndefined();
  });
});
