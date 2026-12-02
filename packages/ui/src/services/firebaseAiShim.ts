/**
 * Re-export Firebase AI Logic surface used by the intent router.
 * Kept in one place so apps can swap backends later.
 */
export {
  FunctionCallingMode,
  getAI,
  getGenerativeModel,
  Schema,
} from "firebase/ai";
export type { FirebaseApp } from "firebase/app";
