import type { Firestore } from "firebase-admin/firestore";

/** Delete messages/events/eventLinks/actions scoped to one accountId. */
export async function wipeAccountScopedData(
  db: Firestore,
  uid: string,
  accountId: string,
): Promise<{ messages: number; events: number; links: number; actions: number }> {
  const counts = { messages: 0, events: 0, links: 0, actions: 0 };

  async function deleteQuery(collection: string, field: string): Promise<number> {
    let deleted = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const snap = await db
        .collection(`users/${uid}/${collection}`)
        .where(field, "==", accountId)
        .limit(400)
        .get();
      if (snap.empty) break;
      const batch = db.batch();
      for (const doc of snap.docs) batch.delete(doc.ref);
      await batch.commit();
      deleted += snap.size;
      if (snap.size < 400) break;
    }
    return deleted;
  }

  counts.messages = await deleteQuery("messages", "accountId");
  counts.events = await deleteQuery("events", "accountId");
  // eventLinks may reference ms/google via fields — delete where either side matches account prefix
  {
    let deleted = 0;
    const snap = await db.collection(`users/${uid}/eventLinks`).limit(500).get();
    const batch = db.batch();
    let n = 0;
    for (const doc of snap.docs) {
      const d = doc.data();
      const ms = String(d.msEventId ?? "");
      const g = String(d.googleEventId ?? "");
      // Links aren't always tagged with accountId; wipe ones that mention this account id in extended props
      if (
        d.accountId === accountId ||
        String(d.googleAccountId ?? "") === accountId ||
        String(d.msAccountId ?? "") === accountId ||
        ms.includes(accountId) ||
        g.includes(accountId)
      ) {
        batch.delete(doc.ref);
        n += 1;
      }
    }
    if (n) await batch.commit();
    deleted += n;
    counts.links = deleted;
  }
  counts.actions = await deleteQuery("actions", "accountId");
  return counts;
}
