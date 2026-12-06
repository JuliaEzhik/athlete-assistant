/**
 * Legacy ladder tests (paraphraseEval, intentRouting corpus, …) measure the
 * pre-understand_v2 path. Production defaults ISELLE_UNDERSTAND_V2 on; keep
 * the suite on the old ladder unless a test explicitly opts in with =1.
 */
if (process.env.ISELLE_UNDERSTAND_V2 === undefined) {
  process.env.ISELLE_UNDERSTAND_V2 = "0";
}
