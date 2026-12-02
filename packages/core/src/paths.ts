import type { UserCollection } from "./model.ts";

/** Firestore path helpers — everything hangs under users/{uid}/... */
export function userPath(uid: string): string {
  return `users/${uid}`;
}

export function userCol(uid: string, collection: UserCollection): string {
  return `users/${uid}/${collection}`;
}

export function userDoc(uid: string, collection: UserCollection, id: string): string {
  return `users/${uid}/${collection}/${id}`;
}

/** Assistant chat thread: users/{uid}/chats/{chatId} */
export function chatPath(uid: string, chatId: string): string {
  return userDoc(uid, "chats", chatId);
}

/** Chat messages: users/{uid}/chats/{chatId}/messages/{messageId} */
export function chatMessagesCol(uid: string, chatId: string): string {
  return `${chatPath(uid, chatId)}/messages`;
}

export function chatMessageDoc(uid: string, chatId: string, messageId: string): string {
  return `${chatMessagesCol(uid, chatId)}/${messageId}`;
}

/** Singleton settings doc id. */
export const SETTINGS_DOC_ID = "default";

/** Singleton memory doc id (preferences / rules / examples). */
export const MEMORY_DOC_ID = "default";
