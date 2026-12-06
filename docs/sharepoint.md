# SharePoint and OneDrive

Mike's native SharePoint connector lets the assistant search and read the
firm's SharePoint sites and the user's own OneDrive through Microsoft Graph.
Each person connects their own Microsoft 365 account from **Settings >
Connectors**, separately for Personal and for each organization workspace.
Graph answers with what that person can already open in Microsoft 365, so
the firm's site, library and folder permissions (ethical walls included)
decide what the assistant can read. The connector is read-only.

A step-by-step registration guide in Polish is in
[pl/sharepoint.md](pl/sharepoint.md).

## Assistant tools

| Tool | What it does |
| --- | --- |
| `sharepoint_search` | Searches SharePoint and OneDrive by name and content (KQL accepted). Returns `drive_id` and `item_id`. |
| `sharepoint_list_sites` | Finds sites the user can access by name. |
| `sharepoint_list_libraries` | Lists a site's document libraries. |
| `sharepoint_list_folder` | Lists a library or folder; without `drive_id`, the user's OneDrive root. |
| `sharepoint_read_file` | Reads `.docx`, PDF and plain-text files as text (60,000 characters at most); other types return a link. |

Each tool can be switched off in the connector's **Manage** dialog, and the
whole connector can be paused from its card. Results carry the same
untrusted-content note as other connectors. Downloads use the native
connector limits (`GOOGLE_DRIVE_MAX_FILE_MB` and the related settings in
`backend/.env.example`), and PDF/DOCX parsing runs in the same bounded child
process as Google Drive.

## Deployment setup

1. In the [Microsoft Entra admin center](https://entra.microsoft.com), open
   **Identity > Applications > App registrations > New registration**.
   - Supported account types: **Accounts in this organizational directory
     only** (single tenant).
   - Redirect URI: platform **Web**,
     `<API_PUBLIC_URL>/user/integrations/sharepoint/oauth/callback`. The
     SharePoint card in Settings shows the exact value while the connector
     is not configured.
2. Under **API permissions**, add the **delegated** Microsoft Graph
   permissions `Files.Read.All` and `Sites.Read.All` (`openid`, `profile`,
   `email` and `offline_access` are requested automatically). If users may
   not consent to apps in your tenant, an administrator selects **Grant
   admin consent**.
3. Under **Certificates & secrets**, create a client secret and note its
   expiry; rotate it before then.
4. Set in `backend/.env` and restart the backend:

   ```bash
   MICROSOFT_TENANT_ID=<Directory (tenant) ID, a GUID>
   MICROSOFT_OAUTH_CLIENT_ID=<Application (client) ID>
   MICROSOFT_OAUTH_CLIENT_SECRET=<client secret value>
   ```

5. Apply migration `20261206_03_microsoft_connectors.sql` (Compose's
   `db-init` and `backend/scripts/migrate.sh` do this).

`MICROSOFT_TENANT_ID` must be the tenant's GUID. A domain name or a
multi-tenant alias (`common`, `organizations`, `consumers`) is rejected, and
sign-in checks the ID token's `tid`, so only accounts from the firm's own
tenant can connect. Guest accounts in that tenant can sign in, with the
access the tenant gives them.

## How the grant is held

- Sign-in uses the authorization code flow with PKCE. The pending state is
  stored hashed and its verifier encrypted, and it expires after ten
  minutes.
- Access and refresh tokens are encrypted with the connector encryption key
  (`MCP_CONNECTORS_ENCRYPTION_SECRET`) in `user_microsoft_tokens`, one row per
  person, workspace and service. Only the service role can read the table.
- A refresh is compare-and-set, so it cannot recreate a disconnected grant or
  overwrite a newer one. Entra's rotated refresh token replaces the old one.
- When Entra answers `invalid_grant` (the consent was revoked, the password
  changed, or a Conditional Access policy requires a new sign-in), the grant
  is deleted and the card shows SharePoint as not connected.
- A grant made for one tenant is never refreshed against another, even if the
  operator changes `MICROSOFT_TENANT_ID`.
- **Delete** removes the grant and pending sign-ins atomically. The consent in
  Entra stays; users remove it at <https://myapps.microsoft.com>, and
  administrators under **Enterprise applications**.
- Leaving or being removed from an organization deletes the member's grants
  for it (foreign key to `org_members`); deleting the account deletes all of
  them (foreign key to `auth.users`).

## Data protection

- A workspace that keeps work on local models (see
  [data-policy.md](data-policy.md)) offers no SharePoint tools, and a
  SharePoint call the model names from memory is not run.
- In a workspace with pseudonymization, file text returned by the tools is
  pseudonymized before it reaches a cloud model. Search terms the model sends
  to SharePoint are restored first, so a search for a client's name or PESEL
  finds their files in the firm's own tenant.
- File content otherwise goes to the chat model like an uploaded document.
  Choose the model and data policy for the workspace accordingly.

## Troubleshooting

| What the user sees | Cause |
| --- | --- |
| Setup instructions when adding the connector | One of the three `MICROSOFT_*` settings is missing or the tenant ID is not a GUID. |
| "Ask your Microsoft 365 administrator to approve the app" | The grant lacks `Files.Read.All`/`Sites.Read.All` or a refresh token; grant admin consent. |
| "Sign in with your organization's Microsoft 365 account" | The account belongs to another tenant. |
| "This SharePoint item is unavailable or access is not permitted" | The user cannot open the item in Microsoft 365. |
| "Microsoft 365 is busy" | Graph throttling (429/503); try again later. |
