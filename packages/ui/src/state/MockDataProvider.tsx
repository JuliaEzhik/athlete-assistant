/**
 * Re-export LiveDataProvider as MockDataProvider for backward-compatible imports.
 * Live path uses Firestore when OAuth accounts are connected; otherwise TEMP mock.
 */
export {
  LiveDataProvider as MockDataProvider,
  useMockData,
  type MockDataApi,
} from "./LiveDataProvider.tsx";
