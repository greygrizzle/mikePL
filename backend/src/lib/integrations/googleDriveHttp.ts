import { googleDriveLimits } from "./googleDriveLimits";
import {
    boundedRequest,
    downloadToTemporaryFile,
    type BoundedHttpErrors,
} from "./boundedHttp";
import { AppError, type ErrorKind } from "../appError";

export const GOOGLE_DRIVE_REQUEST_TIMEOUT_MS = 30_000;
/**
 * A Drive failure with a fixed, user-facing message. The message is for the
 * user; the `kind` (default `google.user_error`: something the user can act
 * on) is what Sentry gets, and `status` is Google's HTTP status when the
 * failure was its response, so an outage groups by `dependency_status`.
 */
export class GoogleDriveUserError extends AppError {
    /** Stable machine-readable reason, when a subclass has one. */
    code?: string;
    /** Google's HTTP status when the failure was its response. */
    status?: number;

    constructor(
        message: string,
        options: { kind?: ErrorKind; status?: number; cause?: unknown } = {},
    ) {
        super(options.kind ?? "google.user_error", message, {
            cause: options.cause,
        });
        if (options.status !== undefined) this.status = options.status;
    }
}

/** Fixed, intentional user messages; never expose Google's response body. */
export function googleDriveHttpError(status: number): GoogleDriveUserError {
    if (status === 401)
        return new GoogleDriveUserError(
            "Google Drive access was rejected. Reconnect Google Drive.",
            { kind: "google.auth_failed", status },
        );
    if (status === 403 || status === 404)
        return new GoogleDriveUserError(
            "This Google Drive file is unavailable or access is not permitted.",
            { status },
        );
    if (status === 429)
        return new GoogleDriveUserError(
            "Google Drive is busy. Please try again later.",
            { kind: "google.api_failed", status },
        );
    return new GoogleDriveUserError(
        "Google Drive could not complete the request. Please try again.",
        { kind: "google.api_failed", status },
    );
}

const GOOGLE_DRIVE_ERRORS: BoundedHttpErrors = {
    timeout: () =>
        new GoogleDriveUserError(
            "Google Drive took too long to respond. Please try again.",
        ),
    tooLarge: (maxBytes, download) =>
        new GoogleDriveUserError(
            download
                ? `This Drive file exceeds this server's ${maxBytes / 1024 / 1024} MiB download limit. Open it in Google Drive.`
                : "Google Drive returned a response that is too large. Please try a smaller request.",
        ),
    status: googleDriveHttpError,
};

/** OAuth/metadata are small and remain bounded in memory. */
export async function googleDriveRequest(
    url: string | URL,
    init: RequestInit = {},
    maxBytes = 1024 * 1024,
): Promise<Response> {
    return boundedRequest(
        url,
        init,
        maxBytes,
        GOOGLE_DRIVE_REQUEST_TIMEOUT_MS,
        GOOGLE_DRIVE_ERRORS,
    );
}

/** Content goes to a private temporary directory, not an API-process buffer.
 * Every caller must use cleanup in finally, including parser failures. */
export async function downloadGoogleDriveFile(
    url: URL,
    token: string,
): Promise<{ filename: string; cleanup: () => Promise<void> }> {
    return downloadToTemporaryFile(
        url,
        { headers: { Authorization: `Bearer ${token}` } },
        googleDriveLimits(),
        GOOGLE_DRIVE_ERRORS,
        "mike-drive-",
    );
}
