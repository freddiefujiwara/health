import { onMounted } from "vue";
import { storeToRefs } from "pinia";
import { PAYLOAD_CACHE_FRESH_MS, useHealthStore } from "@/stores/health";

/**
 * Connect to the health store and fetch data on mount.
 */
export function useHealthData(scope = "full") {
  const store = useHealthStore();
  const { data, loading, error, source, rawResponse } = storeToRefs(store);

  onMounted(() => {
    if (loading.value || error.value) {
      return;
    }
    // Data already in memory is reused on navigation, but once it is
    // older than the payload cache freshness window it is refetched so
    // a long-lived tab does not keep showing a stale snapshot.
    const stale =
      data.value && Date.now() - store.lastFetchedAt >= PAYLOAD_CACHE_FRESH_MS;
    if (scope === "activity") {
      // The activity page loads its own smaller payload; full data
      // already covers it.
      if (!data.value) {
        store.fetchActivity();
      } else if (stale) {
        // Refresh in the scope already held so a full payload is not
        // downgraded to the activity payload.
        if (store.dataScope === "activity") {
          store.fetchActivity();
        } else {
          store.fetchHealth();
        }
      }
    } else if (!data.value || store.dataScope === "activity" || stale) {
      // Other pages need the full payload: fetch when there is no data
      // yet, upgrade an activity-scope store on arrival, and refresh
      // stale data.
      store.fetchHealth();
    }
  });

  return {
    store,
    data,
    loading,
    error,
    source,
    rawResponse,
  };
}
