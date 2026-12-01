import { GetItemCommand } from "@aws-sdk/client-dynamodb";
import { HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import {
  BadRequestException,
  ConflictException,
  GetTranscriptionJobCommand,
  LimitExceededException,
  StartTranscriptionJobCommand,
  TranscribeClient,
} from "@aws-sdk/client-transcribe";

import type { RpidDto } from "@eresearchqut/dmp-api";
import { mockClient } from "aws-sdk-client-mock";
import { FEATURES_OFF } from "model";

import { getRpid } from "../../src/client/dmpClient";
import { getFeatureFlags } from "../../src/client/featureFlagsClient";
import { handler } from "../../src/event/fileUploadHandler";
import dynamoDBClient from "../../src/repository/dynamoDBClient";
import { getResource, putResource } from "../../src/repository/repository";
import * as usageRepository from "../../src/repository/usageRepository";
import { putUsageProfile } from "../../src/repository/usageRepository";
import * as transcriptionService from "../../src/service/transcriptionService";
import { jobStatusUpdated } from "../../src/service/transcriptionService";
import fileMetadata from "./fileMetadata.json";
import fileUploadEvent from "./fileUploadEvent.json";

const IDENTITY_ID = "76c65a59-1c57-489b-be96-020ceaa9675a";
const JOB_ID = "2e9b38b5-1df0-4841-8308-f174fb88aac7";
const RPID = "RPID-1234";
const USERNAME = "testuid";

const project: RpidDto = {
  rpid: RPID,
  title: "My Research Project",
  createdDate: "2026-03-02T00:00:00.000Z",
  lead: { id: "1", name: "Jane Citizen" },
  faculty: { id: 1, name: "Faculty of Science", type: "faculty" },
};

jest.mock("../../src/client/dmpClient", () => ({
  getRpid: jest.fn(),
}));

jest.mock("../../src/client/featureFlagsClient", () => ({
  getFeatureFlags: jest.fn(),
}));

const mockGetRpid = getRpid as jest.MockedFunction<typeof getRpid>;
const mockGetFeatureFlags = getFeatureFlags as jest.MockedFunction<
  typeof getFeatureFlags
>;

describe("fileUploadHandler", () => {
  const transcribeMock = mockClient(TranscribeClient);
  const s3Mock = mockClient(S3Client);

  beforeEach(() => {
    transcribeMock.reset();
    s3Mock.reset();
    mockGetRpid.mockReset();
    mockGetFeatureFlags.mockResolvedValue({ ...FEATURES_OFF, rpid: true });
    transcribeMock.on(StartTranscriptionJobCommand).resolves({
      TranscriptionJob: {
        TranscriptionJobName: "A-Job",
      },
    });
  });

  it("starts a transcription job when the rpid is valid", async () => {
    s3Mock.on(HeadObjectCommand).resolves({
      Metadata: { ...fileMetadata.Metadata, rpid: RPID },
    });
    mockGetRpid.mockResolvedValue(project);

    expect(await handler(fileUploadEvent)).toEqual("Processed 1 uploads");

    expect(mockGetRpid).toHaveBeenCalledWith(IDENTITY_ID, RPID);
    expect(
      transcribeMock.commandCalls(StartTranscriptionJobCommand),
    ).toHaveLength(1);
    expect(await getResource(IDENTITY_ID, JOB_ID)).toEqual(
      expect.objectContaining({
        metadata: expect.objectContaining({ rpid: RPID }),
        rpid: RPID,
        startedAt: expect.any(String),
      }),
    );
    expect(await getResource(IDENTITY_ID, JOB_ID)).not.toHaveProperty(
      "researchProject",
    );
  });

  it("rejects the job when the rpid metadata is missing", async () => {
    s3Mock.on(HeadObjectCommand).resolves(fileMetadata);

    expect(await handler(fileUploadEvent)).toEqual("Processed 0 uploads");

    expect(mockGetRpid).not.toHaveBeenCalled();
    expect(
      transcribeMock.commandCalls(StartTranscriptionJobCommand),
    ).toHaveLength(0);
    expect(await getResource(IDENTITY_ID, JOB_ID)).toEqual(
      expect.objectContaining({
        jobStatusUpdated: {
          detail: {
            TranscriptionJobStatus: "FAILED",
            FailureReason:
              "A Research Plan ID (RPID) is required to start a transcription.",
          },
        },
      }),
    );
  });

  it("rejects the job when the user can't use the rpid", async () => {
    s3Mock.on(HeadObjectCommand).resolves({
      Metadata: { ...fileMetadata.Metadata, rpid: RPID },
    });
    mockGetRpid.mockResolvedValue(undefined);

    expect(await handler(fileUploadEvent)).toEqual("Processed 0 uploads");

    expect(
      transcribeMock.commandCalls(StartTranscriptionJobCommand),
    ).toHaveLength(0);
    expect(await getResource(IDENTITY_ID, JOB_ID)).toEqual(
      expect.objectContaining({
        jobStatusUpdated: {
          detail: {
            TranscriptionJobStatus: "FAILED",
            FailureReason: `The Research Plan ID (RPID) ${RPID} can't be used with QUT Transcribe. It must belong to an active plan in the Data Management Planner that you lead or supervise, or collaborate on with access to QUT Transcribe.`,
          },
        },
      }),
    );
  });

  it("rejects the job when the DMP API is unavailable", async () => {
    s3Mock.on(HeadObjectCommand).resolves({
      Metadata: { ...fileMetadata.Metadata, rpid: RPID },
    });
    mockGetRpid.mockRejectedValue(new Error("connect ECONNREFUSED"));

    expect(await handler(fileUploadEvent)).toEqual("Processed 0 uploads");

    expect(
      transcribeMock.commandCalls(StartTranscriptionJobCommand),
    ).toHaveLength(0);
    expect(await getResource(IDENTITY_ID, JOB_ID)).toEqual(
      expect.objectContaining({
        jobStatusUpdated: {
          detail: {
            TranscriptionJobStatus: "FAILED",
            FailureReason: `The Research Plan ID (RPID) ${RPID} could not be checked with the Data Management Planner. Please try again later.`,
          },
        },
      }),
    );
  });

  it("starts a transcription job without an rpid when the rpid flag is off", async () => {
    mockGetFeatureFlags.mockResolvedValue({ ...FEATURES_OFF, rpid: false });
    s3Mock.on(HeadObjectCommand).resolves(fileMetadata);

    expect(await handler(fileUploadEvent)).toEqual("Processed 1 uploads");

    expect(mockGetRpid).not.toHaveBeenCalled();
    expect(
      transcribeMock.commandCalls(StartTranscriptionJobCommand),
    ).toHaveLength(1);
  });

  it.each([
    true,
    false,
  ])("records on a started job whether the usage log is on: %s", async (usageLog) => {
    mockGetFeatureFlags.mockResolvedValue({ ...FEATURES_OFF, usageLog });
    await putUsageProfile(IDENTITY_ID, USERNAME);
    s3Mock.on(HeadObjectCommand).resolves(fileMetadata);

    await handler(fileUploadEvent);

    expect(await getResource(IDENTITY_ID, JOB_ID)).toEqual(
      expect.objectContaining({ usageLogged: usageLog }),
    );
  });

  it("records the uploader's username on a started job", async () => {
    mockGetFeatureFlags.mockResolvedValue({
      ...FEATURES_OFF,
      rpid: true,
      usageLog: true,
    });
    await putUsageProfile(IDENTITY_ID, USERNAME);
    s3Mock.on(HeadObjectCommand).resolves({
      Metadata: { ...fileMetadata.Metadata, rpid: RPID },
    });
    mockGetRpid.mockResolvedValue(project);

    expect(await handler(fileUploadEvent)).toEqual("Processed 1 uploads");

    expect(await getResource(IDENTITY_ID, JOB_ID)).toEqual(
      expect.objectContaining({ rpid: RPID, username: USERNAME }),
    );
  });

  it("rejects the job when the usage log is on and the uploader has no profile", async () => {
    mockGetFeatureFlags.mockResolvedValue({
      ...FEATURES_OFF,
      rpid: true,
      usageLog: true,
    });
    s3Mock.on(HeadObjectCommand).resolves({
      Metadata: { ...fileMetadata.Metadata, rpid: RPID },
    });
    mockGetRpid.mockResolvedValue(project);

    expect(await handler(fileUploadEvent)).toEqual("Processed 0 uploads");

    expect(mockGetRpid).not.toHaveBeenCalled();
    expect(
      transcribeMock.commandCalls(StartTranscriptionJobCommand),
    ).toHaveLength(0);
    const record = await getResource(IDENTITY_ID, JOB_ID);
    expect(record).toEqual(
      expect.objectContaining({
        jobStatusUpdated: {
          detail: {
            TranscriptionJobStatus: "FAILED",
            FailureReason: expect.stringContaining(
              "This upload couldn't be processed.",
            ),
          },
        },
        usageLogged: true,
      }),
    );
    expect(record).not.toHaveProperty("username");
  });

  it("fails the invocation when the uploader's profile can't be read", async () => {
    mockGetFeatureFlags.mockResolvedValue({ ...FEATURES_OFF, usageLog: true });
    jest
      .spyOn(usageRepository, "getUsageProfile")
      .mockRejectedValueOnce(new Error("ProvisionedThroughputExceeded"));
    s3Mock.on(HeadObjectCommand).resolves(fileMetadata);

    await expect(handler(fileUploadEvent)).rejects.toThrow(
      "ProvisionedThroughputExceeded",
    );

    expect(
      transcribeMock.commandCalls(StartTranscriptionJobCommand),
    ).toHaveLength(0);
    expect(await getResource(IDENTITY_ID, JOB_ID)).toBeUndefined();
  });

  it("records on a rejected job whether the usage log is on", async () => {
    mockGetFeatureFlags.mockResolvedValue({
      ...FEATURES_OFF,
      rpid: true,
      usageLog: true,
    });
    await putUsageProfile(IDENTITY_ID, USERNAME);
    s3Mock.on(HeadObjectCommand).resolves(fileMetadata);

    expect(await handler(fileUploadEvent)).toEqual("Processed 0 uploads");

    expect(await getResource(IDENTITY_ID, JOB_ID)).toEqual(
      expect.objectContaining({
        jobStatusUpdated: {
          detail: {
            TranscriptionJobStatus: "FAILED",
            FailureReason:
              "A Research Plan ID (RPID) is required to start a transcription.",
          },
        },
        username: USERNAME,
        usageLogged: true,
        startedAt: expect.any(String),
      }),
    );
  });

  it("keeps a status recorded before Transcribe's answer", async () => {
    const failed = {
      detail: {
        TranscriptionJobStatus: "FAILED",
        FailureReason: "The media format that you specified isn't valid.",
      },
    };
    mockGetFeatureFlags.mockResolvedValue({ ...FEATURES_OFF, usageLog: true });
    await putUsageProfile(IDENTITY_ID, USERNAME);
    s3Mock.on(HeadObjectCommand).resolves(fileMetadata);
    transcribeMock.on(StartTranscriptionJobCommand).callsFake(async () => {
      await jobStatusUpdated(IDENTITY_ID, JOB_ID, failed);
      return { TranscriptionJob: { TranscriptionJobStatus: "IN_PROGRESS" } };
    });

    expect(await handler(fileUploadEvent)).toEqual("Processed 1 uploads");

    expect(await getResource(IDENTITY_ID, JOB_ID)).toEqual(
      expect.objectContaining({
        jobStatusUpdated: failed,
        transcriptionResponse: {
          TranscriptionJob: { TranscriptionJobStatus: "IN_PROGRESS" },
        },
        usageLogged: true,
      }),
    );
  });

  it("fails the invocation when the feature flags can't be read", async () => {
    mockGetFeatureFlags.mockRejectedValue(new Error("ThrottlingException"));

    await expect(handler(fileUploadEvent)).rejects.toThrow(
      "ThrottlingException",
    );

    expect(
      transcribeMock.commandCalls(StartTranscriptionJobCommand),
    ).toHaveLength(0);
  });

  it("leaves a finished job alone when a repeated upload event is rejected", async () => {
    const finished = {
      downloadKey: `users/${IDENTITY_ID}/${JOB_ID}.json`,
      jobStatusUpdated: { detail: { TranscriptionJobStatus: "COMPLETED" } },
    };
    await putResource(IDENTITY_ID, JOB_ID, finished);
    s3Mock.on(HeadObjectCommand).resolves({
      Metadata: { ...fileMetadata.Metadata, rpid: RPID },
    });
    mockGetRpid.mockRejectedValue(new Error("connect ECONNREFUSED"));

    expect(await handler(fileUploadEvent)).toEqual("Processed 0 uploads");

    expect(await getResource(IDENTITY_ID, JOB_ID)).toEqual(
      expect.objectContaining(finished),
    );
  });

  it("doesn't start a job rejected for a missing profile when its event is repeated", async () => {
    mockGetFeatureFlags.mockResolvedValue({ ...FEATURES_OFF, usageLog: true });
    s3Mock.on(HeadObjectCommand).resolves(fileMetadata);
    await handler(fileUploadEvent);
    const rejected = await getResource(IDENTITY_ID, JOB_ID);

    await putUsageProfile(IDENTITY_ID, USERNAME);
    expect(await handler(fileUploadEvent)).toEqual("Processed 0 uploads");

    expect(
      transcribeMock.commandCalls(StartTranscriptionJobCommand),
    ).toHaveLength(0);
    expect(await getResource(IDENTITY_ID, JOB_ID)).toEqual(rejected);
  });

  it("starts a job once when its event is repeated", async () => {
    mockGetFeatureFlags.mockResolvedValue(FEATURES_OFF);
    s3Mock.on(HeadObjectCommand).resolves(fileMetadata);
    const send = jest.spyOn(dynamoDBClient, "send");

    expect(await handler(fileUploadEvent)).toEqual("Processed 1 uploads");
    expect(await handler(fileUploadEvent)).toEqual("Processed 0 uploads");

    expect(
      transcribeMock.commandCalls(StartTranscriptionJobCommand),
    ).toHaveLength(1);
    // dynalite always reads consistently, so only the request shows it.
    const reads = send.mock.calls
      .map(([command]) => command)
      .filter((command) => command instanceof GetItemCommand);
    expect(reads).toHaveLength(1);
    expect(reads[0].input).toMatchObject({
      TableName: "transcription",
      ConsistentRead: true,
    });
    send.mockRestore();
  });

  it("fails the invocation when it can't read another delivery's decision", async () => {
    mockGetFeatureFlags.mockResolvedValue(FEATURES_OFF);
    s3Mock.on(HeadObjectCommand).resolves(fileMetadata);
    await putResource(IDENTITY_ID, JOB_ID, { accepted: true });
    jest
      .spyOn(transcriptionService, "getTranscription")
      .mockRejectedValueOnce(new Error("ProvisionedThroughputExceeded"));

    await expect(handler(fileUploadEvent)).rejects.toThrow(
      "ProvisionedThroughputExceeded",
    );

    expect(
      transcribeMock.commandCalls(StartTranscriptionJobCommand),
    ).toHaveLength(0);
  });

  it("starts a job another delivery accepted, though this one would reject it", async () => {
    await putResource(IDENTITY_ID, JOB_ID, { accepted: true, rpid: RPID });
    s3Mock.on(HeadObjectCommand).resolves({
      Metadata: { ...fileMetadata.Metadata, rpid: RPID },
    });
    mockGetRpid.mockRejectedValue(new Error("connect ECONNREFUSED"));

    expect(await handler(fileUploadEvent)).toEqual("Processed 1 uploads");

    expect(
      transcribeMock.commandCalls(StartTranscriptionJobCommand),
    ).toHaveLength(1);
    const record = await getResource(IDENTITY_ID, JOB_ID);
    expect(record).toEqual(
      expect.objectContaining({
        accepted: true,
        rpid: RPID,
        transcriptionResponse: expect.anything(),
      }),
    );
    expect(record).not.toHaveProperty("jobStatusUpdated");
  });

  it("starts an accepted job on the retry after Transcribe was unavailable", async () => {
    mockGetFeatureFlags.mockResolvedValue(FEATURES_OFF);
    s3Mock.on(HeadObjectCommand).resolves(fileMetadata);
    transcribeMock
      .on(StartTranscriptionJobCommand)
      .rejectsOnce(
        new LimitExceededException({ message: "Slow down", $metadata: {} }),
      )
      .resolves({ TranscriptionJob: { TranscriptionJobName: "A-Job" } });

    await expect(handler(fileUploadEvent)).rejects.toThrow("Slow down");
    expect(await getResource(IDENTITY_ID, JOB_ID)).toEqual(
      expect.objectContaining({ accepted: true }),
    );

    expect(await handler(fileUploadEvent)).toEqual("Processed 1 uploads");

    expect(await getResource(IDENTITY_ID, JOB_ID)).toEqual(
      expect.objectContaining({
        transcriptionResponse: {
          TranscriptionJob: { TranscriptionJobName: "A-Job" },
        },
      }),
    );
  });

  it("records a job an earlier delivery started but didn't record", async () => {
    mockGetFeatureFlags.mockResolvedValue(FEATURES_OFF);
    s3Mock.on(HeadObjectCommand).resolves(fileMetadata);
    jest
      .spyOn(transcriptionService, "jobStarted")
      .mockRejectedValueOnce(new Error("ProvisionedThroughputExceeded"));
    await expect(handler(fileUploadEvent)).rejects.toThrow(
      "ProvisionedThroughputExceeded",
    );
    transcribeMock
      .on(StartTranscriptionJobCommand)
      .rejects(new ConflictException({ message: "Exists", $metadata: {} }));
    transcribeMock.on(GetTranscriptionJobCommand).resolves({
      TranscriptionJob: { TranscriptionJobStatus: "IN_PROGRESS" },
    });

    expect(await handler(fileUploadEvent)).toEqual("Processed 1 uploads");

    expect(await getResource(IDENTITY_ID, JOB_ID)).toEqual(
      expect.objectContaining({
        transcriptionResponse: {
          TranscriptionJob: { TranscriptionJobStatus: "IN_PROGRESS" },
        },
      }),
    );
  });

  it.each([
    [
      "isn't found",
      () =>
        transcribeMock.on(GetTranscriptionJobCommand).rejects(
          new BadRequestException({
            message: "The requested job couldn't be found.",
            $metadata: {},
          }),
        ),
    ],
    [
      "comes back empty",
      () => transcribeMock.on(GetTranscriptionJobCommand).resolves({}),
    ],
  ])("retries without failing the job when Transcribe's existing job %s", async (_, mockLookup) => {
    mockGetFeatureFlags.mockResolvedValue(FEATURES_OFF);
    s3Mock.on(HeadObjectCommand).resolves(fileMetadata);
    transcribeMock
      .on(StartTranscriptionJobCommand)
      .rejects(new ConflictException({ message: "Exists", $metadata: {} }));
    mockLookup();

    await expect(handler(fileUploadEvent)).rejects.toThrow();

    const record = await getResource(IDENTITY_ID, JOB_ID);
    expect(record).toEqual(expect.objectContaining({ accepted: true }));
    expect(record).not.toHaveProperty("jobStatusUpdated");
    expect(record).not.toHaveProperty("transcriptionResponse");
  });

  it("retries an upload whose metadata couldn't be read", async () => {
    mockGetFeatureFlags.mockResolvedValue(FEATURES_OFF);
    s3Mock
      .on(HeadObjectCommand)
      .rejectsOnce(new Error("SlowDown"))
      .resolves(fileMetadata);

    await expect(handler(fileUploadEvent)).rejects.toThrow("SlowDown");
    expect(await getResource(IDENTITY_ID, JOB_ID)).toBeUndefined();

    expect(await handler(fileUploadEvent)).toEqual("Processed 1 uploads");
  });

  it("fails a job whose parameters Transcribe refuses", async () => {
    mockGetFeatureFlags.mockResolvedValue(FEATURES_OFF);
    s3Mock.on(HeadObjectCommand).resolves(fileMetadata);
    transcribeMock.on(StartTranscriptionJobCommand).rejects(
      new BadRequestException({
        message: "Invalid language options",
        $metadata: {},
      }),
    );

    expect(await handler(fileUploadEvent)).toEqual("Processed 0 uploads");
    expect(await handler(fileUploadEvent)).toEqual("Processed 0 uploads");

    expect(
      transcribeMock.commandCalls(StartTranscriptionJobCommand),
    ).toHaveLength(1);
    expect(await getResource(IDENTITY_ID, JOB_ID)).toEqual(
      expect.objectContaining({
        accepted: true,
        jobStatusUpdated: {
          detail: {
            TranscriptionJobStatus: "FAILED",
            FailureReason: "Invalid language options",
          },
        },
      }),
    );
  });

  it("retries an event without reviving the upload it rejected", async () => {
    const OTHER_JOB_ID = "8d7f1c2a-4b3e-4f6a-9c0d-1e2f3a4b5c6d";
    const [upload] = fileUploadEvent.Records;
    const event = {
      Records: [
        {
          ...upload,
          s3: {
            ...upload.s3,
            object: {
              ...upload.s3.object,
              key: `users/${IDENTITY_ID}/${OTHER_JOB_ID}.upload`,
            },
          },
        },
        upload,
      ],
    };
    mockGetFeatureFlags.mockResolvedValue({
      ...FEATURES_OFF,
      rpid: true,
      usageLog: true,
    });
    await putUsageProfile(IDENTITY_ID, USERNAME);
    s3Mock.on(HeadObjectCommand).resolves({
      Metadata: { ...fileMetadata.Metadata, rpid: RPID },
    });
    // The first delivery can't read the other upload's profile, and finds
    // the DMP down for this one.
    jest
      .spyOn(usageRepository, "getUsageProfile")
      .mockRejectedValueOnce(new Error("ProvisionedThroughputExceeded"));
    mockGetRpid
      .mockRejectedValueOnce(new Error("connect ECONNREFUSED"))
      .mockResolvedValue(project);

    await expect(handler(event)).rejects.toThrow(
      "ProvisionedThroughputExceeded",
    );
    const rejected = await getResource(IDENTITY_ID, JOB_ID);
    expect(rejected?.jobStatusUpdated?.detail?.TranscriptionJobStatus).toEqual(
      "FAILED",
    );

    expect(await handler(event)).toEqual("Processed 1 uploads");

    const starts = transcribeMock.commandCalls(StartTranscriptionJobCommand);
    expect(starts).toHaveLength(1);
    expect(starts[0].args[0].input.TranscriptionJobName).toEqual(
      `${IDENTITY_ID}_${OTHER_JOB_ID}`,
    );
    expect(await getResource(IDENTITY_ID, JOB_ID)).toEqual(rejected);
    expect(rejected).not.toHaveProperty("rpid");
  });
});
