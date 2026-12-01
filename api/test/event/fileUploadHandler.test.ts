import { HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import {
  StartTranscriptionJobCommand,
  TranscribeClient,
} from "@aws-sdk/client-transcribe";

import type { RpidDto } from "@eresearchqut/dmp-api";
import { mockClient } from "aws-sdk-client-mock";
import { FEATURES_OFF } from "model";

import { getRpid } from "../../src/client/dmpClient";
import { getFeatureFlags } from "../../src/client/featureFlagsClient";
import { handler } from "../../src/event/fileUploadHandler";
import { getResource, putResource } from "../../src/repository/repository";
import * as usageRepository from "../../src/repository/usageRepository";
import { putUsageProfile } from "../../src/repository/usageRepository";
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

  it("keeps a status recorded before the job's own record", async () => {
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
});
