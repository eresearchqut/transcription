import type { AttributeValue } from "@aws-sdk/client-dynamodb";
import {
  ConditionalCheckFailedException,
  DeleteItemCommand,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { marshall, unmarshall } from "@aws-sdk/util-dynamodb";

import dynamoDBClient from "./dynamoDBClient";

const tableName = process.env.TABLE_NAME || "transcription";
const TTL_DELTA = 60 * 60 * 24 * 14; // 14 days

export const getResource = (pk: string, sk: string, consistentRead = false) =>
  dynamoDBClient
    .send(
      new GetItemCommand({
        TableName: tableName,
        Key: marshall({ pk, sk }),
        ConsistentRead: consistentRead,
      }),
    )
    .then((result) => result.Item && unmarshall(result.Item));

const resourceItem = (
  pk: string,
  sk: string,
  attributes: Record<string, unknown>,
) =>
  marshall(
    {
      pk,
      sk,
      ...attributes,
      date: new Date().toISOString(),
      ttl: Math.floor(Date.now() / 1000) + TTL_DELTA,
    },
    { removeUndefinedValues: true },
  );

export const putResource = (
  pk: string,
  sk: string,
  attributes: Record<string, unknown>,
) =>
  dynamoDBClient.send(
    new PutItemCommand({
      TableName: tableName,
      Item: resourceItem(pk, sk, attributes),
    }),
  );

/** Resolves false, without writing, when the item already exists. */
export const createResource = (
  pk: string,
  sk: string,
  attributes: Record<string, unknown>,
) =>
  dynamoDBClient
    .send(
      new PutItemCommand({
        TableName: tableName,
        Item: resourceItem(pk, sk, attributes),
        ConditionExpression: "attribute_not_exists(pk)",
      }),
    )
    .then(() => true)
    .catch((error) => {
      if (error instanceof ConditionalCheckFailedException) {
        return false;
      }
      throw error;
    });

type Attributes = Record<
  string,
  string | number | boolean | object | undefined
>;

const assignments = (attributes: Attributes) => {
  const entries = Object.entries(attributes).filter(
    ([, value]) => value !== undefined,
  );
  return {
    expressions: entries.map((_, index) => `#n${index} = :v${index}`),
    names: Object.fromEntries(
      entries.map(([name], index) => [`#n${index}`, name]),
    ),
    values: Object.fromEntries(
      entries.map(([, value], index) => [`:v${index}`, value]),
    ),
  };
};

const unlessConditionFailed = (update: Promise<unknown>) =>
  update
    .then(() => true)
    .catch((error) => {
      if (error instanceof ConditionalCheckFailedException) {
        return false;
      }
      throw error;
    });

/**
 * Resolves false, without writing, when the item doesn't exist or is being
 * deleted, so a handler finishing after the user deleted the job can't
 * recreate or add to its record.
 */
export const updateResources = (
  pk: string,
  sk: string,
  attributes: Attributes,
) => {
  const { expressions, names, values } = assignments(attributes);
  return unlessConditionFailed(
    dynamoDBClient.send(
      new UpdateItemCommand({
        TableName: tableName,
        Key: marshall({ pk, sk }),
        ReturnValues: "UPDATED_NEW",
        UpdateExpression: `set ${[...expressions, "#date = :date", "#ttl = :ttl"].join(", ")}`,
        ConditionExpression:
          "attribute_exists(pk) AND attribute_not_exists(#deletedAt)",
        ExpressionAttributeNames: {
          ...names,
          "#date": "date",
          "#ttl": "ttl",
          "#deletedAt": "deletedAt",
        },
        ExpressionAttributeValues: marshall(
          {
            ...values,
            ":date": new Date().toISOString(),
            ":ttl": Math.floor(Date.now() / 1000) + TTL_DELTA,
          },
          { removeUndefinedValues: true },
        ),
      }),
    ),
  );
};

export const updateResource = (
  pk: string,
  sk: string,
  attributeName: string,
  attributeValue: string | object,
) => updateResources(pk, sk, { [attributeName]: attributeValue });

/**
 * Marks the item as being deleted, keeping the time it was first marked, and
 * sets any attributes given. Resolves false, without writing, when the item
 * doesn't exist.
 */
export const markResourceDeleted = (
  pk: string,
  sk: string,
  attributes: Attributes = {},
) => {
  const { expressions, names, values } = assignments(attributes);
  return unlessConditionFailed(
    dynamoDBClient.send(
      new UpdateItemCommand({
        TableName: tableName,
        Key: marshall({ pk, sk }),
        UpdateExpression: `set ${[
          "#deletedAt = if_not_exists(#deletedAt, :deletedAt)",
          ...expressions,
        ].join(", ")}`,
        ConditionExpression: "attribute_exists(pk)",
        ExpressionAttributeNames: { ...names, "#deletedAt": "deletedAt" },
        ExpressionAttributeValues: marshall(
          { ...values, ":deletedAt": new Date().toISOString() },
          { removeUndefinedValues: true },
        ),
      }),
    ),
  );
};

export const deleteResource = (pk: string, sk: string) =>
  dynamoDBClient.send(
    new DeleteItemCommand({
      TableName: tableName,
      Key: marshall({ pk, sk }),
    }),
  );

export const getResources = async (
  pk: string,
  exclusiveStartKey?: Record<string, AttributeValue>,
) => {
  const items: Record<string, any> = [];
  let lastEvaluatedKey: Record<string, AttributeValue> | undefined;
  do {
    const { LastEvaluatedKey, Items } = await dynamoDBClient.send(
      new QueryCommand({
        TableName: tableName,
        ExclusiveStartKey: exclusiveStartKey,
        KeyConditionExpression: "#pk = :pk",
        ExpressionAttributeNames: {
          "#pk": "pk",
        },
        ExpressionAttributeValues: marshall({
          ":pk": pk,
        }),
      }),
    );
    for (const item of Items ?? []) {
      items.push(unmarshall(item));
    }
    lastEvaluatedKey = LastEvaluatedKey;
  } while (lastEvaluatedKey);
  return items;
};
