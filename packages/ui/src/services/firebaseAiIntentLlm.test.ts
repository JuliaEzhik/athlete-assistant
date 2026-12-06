import { describe, expect, it } from "vitest";
import { TOOL_REGISTRY } from "@chief/core";
import { jsonSchemaToFirebaseSchema } from "./firebaseAiIntentLlm.ts";

describe("jsonSchemaToFirebaseSchema", () => {
  it("keeps ask_clarification.options as an array of objects", () => {
    const ask = TOOL_REGISTRY.find((t) => t.name === "ask_clarification");
    expect(ask).toBeTruthy();
    const schema = jsonSchemaToFirebaseSchema(ask!.parameters);
    const json = schema.toJSON() as {
      type: string;
      properties: Record<string, { type: string; items?: { type: string; properties?: Record<string, unknown> } }>;
    };
    expect(json.type).toBe("object");
    expect(json.properties.options?.type).toBe("array");
    expect(json.properties.options?.items?.type).toBe("object");
    expect(json.properties.options?.items?.properties).toMatchObject({
      label: expect.objectContaining({ type: "string" }),
      value: expect.objectContaining({ type: "string" }),
    });
  });

  it("supports boolean and integer recursively", () => {
    const schema = jsonSchemaToFirebaseSchema({
      type: "object",
      properties: {
        cancel: { type: "boolean", description: "Cancel the event" },
        ordinal: { type: "integer", description: "1-based index" },
        nested: {
          type: "object",
          properties: {
            flags: {
              type: "array",
              items: { type: "boolean" },
            },
          },
          required: ["flags"],
        },
      },
      required: ["cancel"],
    });
    const json = schema.toJSON() as {
      properties: Record<string, { type: string; items?: { type: string } }>;
    };
    expect(json.properties.cancel?.type).toBe("boolean");
    expect(json.properties.ordinal?.type).toBe("integer");
    const nested = json.properties.nested as {
      type: string;
      properties: { flags: { type: string; items: { type: string } } };
    };
    expect(nested.type).toBe("object");
    expect(nested.properties.flags.type).toBe("array");
    expect(nested.properties.flags.items.type).toBe("boolean");
  });
});
