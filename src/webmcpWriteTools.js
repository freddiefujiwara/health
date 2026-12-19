// WebMCP write tools for the health dashboard: the share-link card on
// the overview page (医師向け一時閲覧リンク), the only thing the signed-in
// screen changes on the server. Like the card, they are for the owner
// only: a share-link viewer never gets them. They go through the same
// guards as the read tools (hide-numbers mode, sign-in ended / changed /
// expired), and the store checks the sign-in again right before the
// request and before it commits the answer.
import { OWNER_ONLY_ERROR, SIGN_IN_CHANGED_ERROR } from "@/stores/health";
import { SESSION_CHANGED_ERROR } from "@/webmcp";

const DESTRUCTIVE_WRITE = { readOnlyHint: false, destructiveHint: true };
const SHOWN_ON =
  "The link itself is not returned: it is shown in the 医師向け一時閲覧リンク card on the overview page, where the owner can copy it.";

/** The tool's answer for an error thrown by the store's share actions. */
function failure(error, what) {
  const message = error?.message ?? "request failed";
  if (message === SIGN_IN_CHANGED_ERROR) {
    return { error: SESSION_CHANGED_ERROR };
  }
  if (message === OWNER_ONLY_ERROR) {
    return { error: OWNER_ONLY_ERROR };
  }
  return { error: `Could not ${what}: ${message}` };
}

/**
 * Run an owner-only share action under the sign-in the call starts
 * with. Share-link viewers and signed-out pages are refused before
 * anything is sent.
 */
async function ownerWrite(store, what, run) {
  const sessionKey = store.webMcpSessionKey();
  if (!sessionKey) {
    return { error: SESSION_CHANGED_ERROR };
  }
  if (!store.hasSession || store.shareMode) {
    return { error: OWNER_ONLY_ERROR };
  }
  try {
    return await run(sessionKey);
  } catch (error) {
    return failure(error, what);
  }
}

/** Build the WebMCP write tools for the health store. */
export function createHealthWebMcpWriteTools(store) {
  return [
    {
      name: "issue_share_link",
      description:
        "Issue a new temporary link that lets anyone who has it view this health data for one month without signing in (the doctor link on the overview page). Owner only. Issuing a new link turns off the previous link right away, and that cannot be undone. The link is not returned: the owner copies it from the overview page.",
      inputSchema: { type: "object", properties: {} },
      annotations: DESTRUCTIVE_WRITE,
      async execute() {
        return ownerWrite(store, "issue the share link", async (expectSessionKey) => {
          const issued = await store.issueShare({ expectSessionKey });
          return { ok: true, expiresAt: issued.expiresAt ?? null, note: `${SHOWN_ON} Any earlier link no longer works.` };
        });
      },
    },
    {
      name: "revoke_share_link",
      description:
        "Turn off the temporary view link right away, so nobody can open the health data with it any more. Owner only. This cannot be undone; a new link can be issued instead.",
      inputSchema: { type: "object", properties: {} },
      annotations: DESTRUCTIVE_WRITE,
      async execute() {
        return ownerWrite(store, "turn off the share link", async (expectSessionKey) => {
          await store.revokeShare({ expectSessionKey });
          return { ok: true, revoked: true };
        });
      },
    },
  ];
}
