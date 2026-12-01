process.env.AWS_XRAY_SDK_ENABLED = "false";
process.env.AWS_XRAY_CONTEXT_MISSING = "IGNORE_ERROR";

import { FEATURES_OFF } from "model";
import request from "supertest";

import api from "../../src/api/api";
import { getFeatureFlags } from "../../src/client/featureFlagsClient";
import { getUsageProfile } from "../../src/repository/usageRepository";

jest.mock("../../src/client/featureFlagsClient", () => ({
  getFeatureFlags: jest.fn(),
}));

const mockGetFeatureFlags = getFeatureFlags as jest.MockedFunction<
  typeof getFeatureFlags
>;

const authorizationHeader = (claims: Record<string, unknown>): string => {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64");
  return `Bearer header.${payload}.signature`;
};

const IDENTITY_ID = "test-user";
const UID = "testuid";

describe("PUT /user", () => {
  beforeEach(() => {
    mockGetFeatureFlags.mockResolvedValue({ ...FEATURES_OFF, usageLog: true });
  });

  it("records the username from the token against the identity id", async () => {
    const response = await request(api)
      .put("/user")
      .set(
        "Authorization",
        authorizationHeader({
          "custom:qutIdentityId": IDENTITY_ID,
          "custom:uid": UID,
        }),
      );

    expect(response.status).toBe(204);
    expect(await getUsageProfile(IDENTITY_ID)).toEqual({
      pk: `USER#${IDENTITY_ID}`,
      sk: "PROFILE",
      identityId: IDENTITY_ID,
      username: UID,
      updatedAt: expect.any(String),
    });
  });

  it("records nothing while the usage log is off", async () => {
    mockGetFeatureFlags.mockResolvedValue({ ...FEATURES_OFF, usageLog: false });

    const response = await request(api)
      .put("/user")
      .set(
        "Authorization",
        authorizationHeader({
          "custom:qutIdentityId": IDENTITY_ID,
          "custom:uid": UID,
        }),
      );

    expect(response.status).toBe(204);
    expect(await getUsageProfile(IDENTITY_ID)).toBeUndefined();
  });

  it("doesn't need a uid claim while the usage log is off", async () => {
    mockGetFeatureFlags.mockResolvedValue({ ...FEATURES_OFF, usageLog: false });

    const response = await request(api)
      .put("/user")
      .set(
        "Authorization",
        authorizationHeader({ "custom:qutIdentityId": IDENTITY_ID }),
      );

    expect(response.status).toBe(204);
  });

  it("reads a token whose claims aren't ASCII", async () => {
    const response = await request(api)
      .put("/user")
      .set(
        "Authorization",
        authorizationHeader({
          "custom:qutIdentityId": IDENTITY_ID,
          "custom:uid": UID,
          name: "Zoë O’Brien",
        }),
      );

    expect(response.status).toBe(204);
    expect(await getUsageProfile(IDENTITY_ID)).toEqual(
      expect.objectContaining({ username: UID }),
    );
  });

  it("returns 500 when the token has no uid claim", async () => {
    const response = await request(api)
      .put("/user")
      .set(
        "Authorization",
        authorizationHeader({ "custom:qutIdentityId": IDENTITY_ID }),
      );

    expect(response.status).toBe(500);
    expect(await getUsageProfile(IDENTITY_ID)).toBeUndefined();
  });
});
