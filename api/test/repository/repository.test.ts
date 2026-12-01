import {
  getResource,
  markResourceDeleted,
  putResource,
  updateResource,
} from "../../src/repository/repository";

describe("repository", () => {
  it("should be able to put a resource and then retrieve it", async () => {
    await putResource("pk", "sk", { foo: "bar", value: "none" });

    expect(await getResource("pk", "sk")).toEqual(
      expect.objectContaining({
        foo: "bar",
        pk: "pk",
        sk: "sk",
        value: "none",
      }),
    );

    await updateResource("pk", "sk", "foo", { bar: "nar" });

    expect(await getResource("pk", "sk")).toEqual(
      expect.objectContaining({
        foo: {
          bar: "nar",
        },
        pk: "pk",
        sk: "sk",
        value: "none",
      }),
    );

    await updateResource("pk", "sk", "wa", "far");

    expect(await getResource("pk", "sk")).toEqual(
      expect.objectContaining({
        foo: {
          bar: "nar",
        },
        wa: "far",
        pk: "pk",
        sk: "sk",
        value: "none",
      }),
    );
  });

  it("doesn't create, or add to, the item of a deleted job", async () => {
    expect(await updateResource("pk", "missing", "foo", "bar")).toBe(false);
    expect(await getResource("pk", "missing")).toBeUndefined();

    await putResource("pk", "sk", { foo: "bar" });
    expect(await markResourceDeleted("pk", "sk")).toBe(true);

    expect(await updateResource("pk", "sk", "foo", "baz")).toBe(false);
    expect(await getResource("pk", "sk")).toEqual(
      expect.objectContaining({ foo: "bar", deletedAt: expect.any(String) }),
    );
  });
});
