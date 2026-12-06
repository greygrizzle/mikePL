import { googleDriveLimits } from "./googleDriveLimits";
import {
    boundedRequest,
    downloadToTemporaryFile,
    type BoundedHttpErrors,
} from "./boundedHttp";
import { AppError, type ErrorKind } from "../appError";

// Bounded HTTP for the Microsoft 365 connectors (SharePoint/OneDrive through
// Microsoft Graph). Same limits as Google Drive: one operator budget for
// every native file connector.

export const MICROSOFT_REQUEST_TIMEOUT_MS = 30_000;

/**
 * A Microsoft 365 failure with a fixed, user-facing message. The message is
 * for the user; the `kind` (default `microsoft.user_error`) is what Sentry
 * gets, and `status` is Microsoft's HTTP status when the failure was its
 * response.
 */
export class MicrosoftUserError extends AppError {
    /** Stable machine-readable reason, when a subclass has one. */
    code?: string;
    /** Microsoft's HTTP status when the failure was its response. */
    status?: number;

    constructor(
        message: string,
        options: { kind?: ErrorKind; status?: number; cause?: unknown } = {},
    ) {
        super(options.kind ?? "microsoft.user_error", message, {
            cause: options.cause,
        });
        if (options.status !== undefined) this.status = options.status;
    }
}

/** Fixed, intentional user messages; never expose Graph's response body. */
export function microsoftHttpError(status: number): MicrosoftUserError {
    if (status === 401)
        return new MicrosoftUserError(
            "Microsoft 365 access was rejected. Reconnect SharePoint.",
            { kind: "microsoft.auth_failed", status },
        );
    if (status === 403 || status === 404)
        return new MicrosoftUserError(
            "This SharePoint item is unavailable or access is not permitted.",
            { status },
        );
    if (status === 429 || status === 503)
        return new MicrosoftUserError(
            "Microsoft 365 is busy. Please try again later.",
            { kind: "microsoft.api_failed", status },
        );
    return new MicrosoftUserError(
        "Microsoft 365 could not complete the request. Please try again.",
        { kind: "microsoft.api_failed", status },
    );
}

const MICROSOFT_ERRORS: BoundedHttpErrors = {
    timeout: () =>
        new MicrosoftUserError(
            "Microsoft 365 took too long to respond. Please try again.",
        ),
    tooLarge: (maxBytes, download) =>
        new MicrosoftUserError(
            download
                ? `This SharePoint file exceeds this server's ${maxBytes / 1024 / 1024} MiB download limit. Open it in SharePoint.`
                : "Microsoft 365 returned a response that is too large. Please try a smaller request.",
        ),
    status: microsoftHttpError,
};

/** OAuth and Graph metadata are small and stay bounded in memory. */
export async function microsoftRequest(
    url: string | URL,
    init: RequestInit = {},
    maxBytes = 1024 * 1024,
): Promise<Response> {
    return boundedRequest(
        url,
        init,
        maxBytes,
        MICROSOFT_REQUEST_TIMEOUT_MS,
        MICROSOFT_ERRORS,
    );
}

/**
 * Graph's `@microsoft.graph.downloadUrl` is a short-lived, pre-authenticated
 * link to the tenant's SharePoint host. It is fetched without the Graph
 * bearer token, so only an https SharePoint Online host is accepted: a
 * response that pointed elsewhere must not make the server fetch it.
 */
export function isSharePointDownloadUrl(value: unknown): value is string {
    if (typeof value !== "string") return false;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return false;
    }
    return (
        url.protocol === "https:" &&
        !url.username &&
        !url.password &&
        (url.port === "" || url.port === "443") &&
        /^[a-z0-9-]+\.sharepoint\.com$/i.test(url.hostname)
    );
}

/** Content goes to a private temporary directory, not an API-process buffer.
 * Every caller must use cleanup in finally, including parser failures. */
export async function downloadSharePointFile(
    downloadUrl: string,
): Promise<{ filename: string; cleanup: () => Promise<void> }> {
    if (!isSharePointDownloadUrl(downloadUrl))
        throw new MicrosoftUserError(
            "Microsoft 365 returned an unexpected download location.",
            { kind: "microsoft.api_failed" },
        );
    return downloadToTemporaryFile(
        downloadUrl,
        {},
        googleDriveLimits(),
        MICROSOFT_ERRORS,
        "mike-sharepoint-",
    );
}
