/**
 * Gemini intent router via Firebase AI Logic (function calling, mode AUTO).
 * Exposes Iselle manager tools only (delegate_* / answer_directly).
 */
import {
  FunctionCallingMode,
  getAI,
  getGenerativeModel,
  Schema,
  type FirebaseApp,
} from "./firebaseAiShim.ts";
import type { IntentLlm, IntentLlmDecision } from "@chief/core";

const MANAGER_TOOL_NAME_SET = new Set([
  "delegate_scheduler",
  "delegate_mail",
  "delegate_briefing",
  "answer_directly",
]);

function jsonSchemaToFirebaseSchema(parameters: {
  type: string;
  properties: Record<string, unknown>;
  required?: string[];
}): ReturnType<typeof Schema.object> {
  const props: Record<string, ReturnType<typeof Schema.string>> = {};
  for (const [key, raw] of Object.entries(parameters.properties)) {
    const p = raw as {
      type?: string;
      description?: string;
      enum?: string[];
    };
    if (p.type === "number") {
      props[key] = Schema.number({ description: p.description }) as never;
    } else if (p.enum?.length) {
      props[key] = Schema.enumString({
        description: p.description,
        enum: p.enum,
      }) as never;
    } else {
      props[key] = Schema.string({ description: p.description });
    }
  }
  return Schema.object({
    properties: props,
    optionalProperties: Object.keys(props).filter(
      (k) => !(parameters.required ?? []).includes(k),
    ),
  });
}

export function createFirebaseIntentLlm(app: FirebaseApp, modelName = "gemini-2.0-flash"): IntentLlm {
  const ai = getAI(app);
  return {
    async route({ userText, systemPrompt, tools }): Promise<IntentLlmDecision> {
      const functionDeclarations = tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: jsonSchemaToFirebaseSchema(t.parameters),
      }));

      const model = getGenerativeModel(ai, {
        model: modelName,
        systemInstruction: systemPrompt,
        tools: [{ functionDeclarations: functionDeclarations as never }],
        toolConfig: {
          functionCallingConfig: { mode: FunctionCallingMode.AUTO },
        },
      });

      const result = await model.generateContent(userText);
      const calls = result.response.functionCalls?.() ?? [];
      if (calls.length > 0) {
        const call = calls[0]!;
        const name = String(call.name);
        if (!MANAGER_TOOL_NAME_SET.has(name)) {
          return { kind: "failed", error: `unknown_manager_tool:${name}` };
        }
        const args =
          call.args && typeof call.args === "object"
            ? (call.args as Record<string, unknown>)
            : {};
        return { kind: "tool_call", name, args };
      }
      const text = result.response.text?.() ?? "";
      if (text.trim()) return { kind: "text", text: text.trim() };
      return { kind: "failed", error: "empty_model_response" };
    },
  };
}
