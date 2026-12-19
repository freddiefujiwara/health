<script setup>
import { computed, onBeforeUnmount, onMounted, watch } from "vue";
import { RouterLink, RouterView } from "vue-router";
import { storeToRefs } from "pinia";
import { useUiStore } from "@/stores/ui";
import { useHealthData } from "@/composables/useHealthData";
import { useAppShellViewModel } from "@/features/app/useAppShellViewModel";
import { formatShareExpiry } from "@/domain/share";
import { registerWebMcpTools, withPrivacyGuard, withSessionGuard } from "@/webmcp";
import { SESSION_TOKEN_STORAGE_KEY, SHARE_TOKEN_STORAGE_KEY } from "@/stores/health";
import { createHealthWebMcpTools } from "@/webmcpTools";

const uiStore = useUiStore();
const { privacyLabel } = storeToRefs(uiStore);
uiStore.applyToDocument();

const { error, source } = useHealthData();
const {
  healthStore,
  hasGoogleClientId,
  gateErrorMessage,
  initialLoading,
  showLoginGate,
  showShareExpired,
  googleScriptError,
  googleButtonRoot,
  idToken,
  logout,
} = useAppShellViewModel();

const shareExpiresLabel = computed(() =>
  healthStore.shareExpiresAt ? formatShareExpiry(healthStore.shareExpiresAt) : "",
);

// Doctor share view is always open: suspend privacy masking (the owner's
// saved preference is untouched and applies again outside share mode).
watch(
  () => healthStore.shareMode,
  (shareMode) => {
    uiStore.setPrivacySuspended(shareMode);
  },
  { immediate: true },
);

// WebMCP: expose read-only tools to AI agents in the browser (no-op
// where the browser has no modelContext).
let webMcpController = null;
onMounted(() => {
  webMcpController = registerWebMcpTools(
    withSessionGuard(
      withPrivacyGuard(
        createHealthWebMcpTools(healthStore),
        () => uiStore.privateMode && !uiStore.privacySuspended,
      ),
      () =>
        globalThis.localStorage?.getItem(SESSION_TOKEN_STORAGE_KEY) ||
        globalThis.sessionStorage?.getItem(SHARE_TOKEN_STORAGE_KEY) ||
        "",
    ),
  );
});
onBeforeUnmount(() => {
  webMcpController?.abort();
});
</script>

<template>
  <div class="layout">
    <header class="header">
      <h1>健康可視化</h1>
      <div class="header-actions">
        <nav class="nav" aria-label="Primary">
          <RouterLink to="/">概要</RouterLink>
          <RouterLink to="/body">体組成</RouterLink>
          <RouterLink to="/nutrition">食事</RouterLink>
          <RouterLink to="/steps">歩数</RouterLink>
          <RouterLink to="/labs">検査結果</RouterLink>
          <RouterLink to="/activity">活動時間</RouterLink>
        </nav>
        <div class="header-buttons">
          <button v-if="!healthStore.shareMode" class="theme-toggle" type="button" @click="uiStore.togglePrivacy">
            {{ privacyLabel }}
          </button>
          <button class="icon-button" type="button" title="テーマ切り替え" @click="uiStore.toggleTheme">
            ◐
          </button>
          <button v-if="idToken" class="icon-button" type="button" title="サインアウト" @click="logout">
            ⎋
          </button>
        </div>
      </div>
    </header>
    <main>
      <section v-if="initialLoading" class="table-wrap auth-gate" aria-busy="true">
        <div class="spinner" aria-hidden="true"></div>
        <p class="meta">読み込んでいます…</p>
      </section>
      <section v-else-if="showShareExpired" class="table-wrap auth-gate">
        <h2 class="section-title">リンクの有効期限が切れています</h2>
        <p class="meta">
          この一時アクセスリンクは無効か、期限切れです。発行者に新しいリンクを依頼してください。
        </p>
      </section>
      <section v-else-if="showLoginGate" class="table-wrap auth-gate">
        <h2 class="section-title">Googleログインが必要です</h2>
        <p class="meta">許可されたアカウントでサインインしてください。</p>
        <p v-if="gateErrorMessage" class="error">{{ gateErrorMessage }}</p>
        <p v-if="googleScriptError" class="error">
          Googleログインスクリプトの読み込みに失敗しました。広告ブロック等を解除して再読み込みしてください。
        </p>
        <div ref="googleButtonRoot" class="google-login-button"></div>
        <p v-if="!hasGoogleClientId" class="error">
          VITE_GOOGLE_CLIENT_ID が未設定です。
        </p>
      </section>
      <template v-else>
        <p v-if="healthStore.shareMode" class="meta">
          医師向け閲覧リンクで表示中です<template v-if="shareExpiresLabel">（{{ shareExpiresLabel }} まで有効）</template>。数値はそのまま表示されます。
        </p>
        <p v-if="error" class="error">{{ error }}</p>
        <p v-if="source === 'mock'" class="meta">サンプルデータを表示しています。</p>
        <RouterView />
      </template>
    </main>
  </div>
</template>
