import {
  ConditionalCheckFailedException,
  GetItemCommand,
  PutItemCommand,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";

import {
  USAGE_PROFILE_SK,
  type UsageProfile,
  type UsageRecord,
  usagePartitionKey,
} from "model";

import dynamoDBClient from "./dynamoDBClient";

const usageTableName = process.env.USAGE_TABLE_NAME || "transcription-usage";

const WRITE_ONCE_ATTRIBUTES = new Set([
  "startedAt",
  "usageMonth",
  "completedAt",
  "deletedAt",
]);

/**
 * Removed when the latest image has none, as when a job or translation that
 * failed is started again. Other attributes an image lacks are left alone, so
 * replaying an older image doesn't remove metered units.
 */
const CLEARED_WHEN_ABSENT: (keyof UsageRecord)[] = [
  "failureReason",
  "translationFailureReason",
];

/**
 * Writes a job's usage from one stream image. The stream delivers a job's
 * images in the order DynamoDB applied them, and each image is complete, so
 * the latest write is the job's current state. The images' dates can't order
 * them, because each handler stamps its write before sending it, and two
 * handlers' writes can be applied in the opposite order.
 */
export const putUsageRecord = async (record: UsageRecord) => {
  const { pk, sk, ...attributes } = record;
  const entries = Object.entries(attributes).filter(
    ([, value]) => value !== undefined,
  );
  const removals = CLEARED_WHEN_ABSENT.filter(
    (name) => record[name] === undefined,
  );

  const assignments = entries.map(([name], index) =>
    WRITE_ONCE_ATTRIBUTES.has(name)
      ? `#n${index} = if_not_exists(#n${index}, :v${index})`
      : `#n${index} = :v${index}`,
  );
  const removeClause =
    removals.length > 0
      ? ` remove ${removals.map((_, index) => `#r${index}`).join(", ")}`
      : "";

  await dynamoDBClient.send(
    new UpdateItemCommand({
      TableName: usageTableName,
      Key: marshall({ pk, sk }),
      UpdateExpression: `set ${assignments.join(", ")}${removeClause}`,
      ExpressionAttributeNames: Object.fromEntries([
        ...entries.map(([name], index) => [`#n${index}`, name]),
        ...removals.map((name, index) => [`#r${index}`, name]),
      ]),
      ExpressionAttributeValues: marshall(
        Object.fromEntries(
          entries.map(([, value], index) => [`:v${index}`, value]),
        ),
        { removeUndefinedValues: true },
      ),
    }),
  );
};

/**
 * Adds usage to a job's existing usage record. Resolves false, without
 * writing, when the job has none, as when it was uploaded while the log was
 * off.
 */
export const addToUsageRecord = async (
  pk: string,
  sk: string,
  usage: Partial<Omit<UsageRecord, "pk" | "sk">>,
) => {
  const entries = Object.entries(usage).filter(
    ([, value]) => value !== undefined,
  );
  if (entries.length === 0) {
    return true;
  }
  try {
    await dynamoDBClient.send(
      new UpdateItemCommand({
        TableName: usageTableName,
        Key: marshall({ pk, sk }),
        UpdateExpression: `set ${entries.map((_, index) => `#n${index} = :v${index}`).join(", ")}`,
        ConditionExpression: "attribute_exists(pk)",
        ExpressionAttributeNames: Object.fromEntries(
          entries.map(([name], index) => [`#n${index}`, name]),
        ),
        ExpressionAttributeValues: marshall(
          Object.fromEntries(
            entries.map(([, value], index) => [`:v${index}`, value]),
          ),
        ),
      }),
    );
    return true;
  } catch (error) {
    if (error instanceof ConditionalCheckFailedException) {
      return false;
    }
    throw error;
  }
};

export const markUsageRecordExpired = (
  pk: string,
  sk: string,
  expiredAt: string,
) =>
  dynamoDBClient.send(
    new UpdateItemCommand({
      TableName: usageTableName,
      Key: marshall({ pk, sk }),
      UpdateExpression:
        "set #expiredAt = if_not_exists(#expiredAt, :expiredAt)",
      ExpressionAttributeNames: { "#expiredAt": "expiredAt" },
      ExpressionAttributeValues: marshall({ ":expiredAt": expiredAt }),
    }),
  );

export const putUsageProfile = (identityId: string, username: string) => {
  const profile: UsageProfile = {
    pk: usagePartitionKey(identityId),
    sk: USAGE_PROFILE_SK,
    identityId,
    username,
    updatedAt: new Date().toISOString(),
  };
  return dynamoDBClient.send(
    new PutItemCommand({ TableName: usageTableName, Item: marshall(profile) }),
  );
};

/**
 * Reads consistently, because the frontend writes the profile moments before
 * the upload that triggers this read.
 */
export const getUsageProfile = async (
  identityId: string,
): Promise<UsageProfile | undefined> => {
  const { Item } = await dynamoDBClient.send(
    new GetItemCommand({
      TableName: usageTableName,
      Key: marshall({
        pk: usagePartitionKey(identityId),
        sk: USAGE_PROFILE_SK,
      }),
      ConsistentRead: true,
    }),
  );
  return Item ? (unmarshall(Item) as UsageProfile) : undefined;
};
