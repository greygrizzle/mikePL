import { mkdtemp, open, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Bounded HTTP for the native file connectors (Google Drive, Microsoft
// SharePoint/OneDrive). Every request has an idle and a total deadline and a
// byte cap; file content streams to a private temporary file instead of an
// API-process buffer. Each connector supplies its own user-facing errors.

/** The fixed, user-facing errors a connector raises for a bounded request. */
export type BoundedHttpErrors = {
    /** No progress within the idle deadline, or the total deadline passed. */
    timeout: () => Error;
    /** The response exceeded the byte cap; `download` for file content. */
    tooLarge: (maxBytes: number, download: boolean) => Error;
    /** A file download answered with this non-2xx status. */
    status: (status: number) => Error;
};

export type BoundedResponseOptions = {
    idleMs: number;
    totalMs: number;
    /** File content: a non-2xx status is an error, not a response to read. */
    download?: boolean;
    onResponse?: (response: Response) => void;
};

/** Streams one response into `onChunk` within the byte cap and deadlines. */
export async function consumeBoundedResponse(
    url: string | URL,
    init: RequestInit,
    maxBytes: number,
    onChunk: (chunk: Uint8Array) => Promise<void>,
    options: BoundedResponseOptions,
    errors: BoundedHttpErrors,
): Promise<number> {
    const controller = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const totalTimer = setTimeout(() => controller.abort(), options.totalMs);
    let idleTimer = setTimeout(() => controller.abort(), options.idleMs);
    const progress = () => {
        if (controller.signal.aborted) return;
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => controller.abort(), options.idleMs);
    };
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => {
            void reader?.cancel().catch(() => {});
            reject(errors.timeout());
        };
        controller.signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
        return await Promise.race([
            aborted,
            (async () => {
                const response = await fetch(url, {
                    ...init,
                    redirect: "error",
                    signal: controller.signal,
                });
                options.onResponse?.(response);
                reader = response.body?.getReader();
                const tooLarge = () => errors.tooLarge(maxBytes, !!options.download);
                if (controller.signal.aborted) {
                    await reader?.cancel();
                    throw errors.timeout();
                }
                if (options.download && !response.ok) {
                    await reader?.cancel();
                    throw errors.status(response.status);
                }
                if (Number(response.headers.get("content-length")) > maxBytes) {
                    await reader?.cancel();
                    throw tooLarge();
                }
                progress();
                let size = 0;
                if (reader) {
                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        size += value.byteLength;
                        if (size > maxBytes) {
                            await reader.cancel();
                            throw tooLarge();
                        }
                        if (controller.signal.aborted)
                            throw new Error("request aborted");
                        await onChunk(value);
                        progress();
                    }
                }
                return response.status;
            })(),
        ]);
    } finally {
        clearTimeout(totalTimer);
        clearTimeout(idleTimer);
        if (onAbort) controller.signal.removeEventListener("abort", onAbort);
        // Also stop a body if the sink (e.g. a full disk) failed.
        void reader?.cancel().catch(() => {});
    }
}

/** A small JSON/metadata request, kept in memory within `maxBytes`. */
export async function boundedRequest(
    url: string | URL,
    init: RequestInit,
    maxBytes: number,
    timeoutMs: number,
    errors: BoundedHttpErrors,
): Promise<Response> {
    const chunks: Uint8Array[] = [];
    const headers = new Headers();
    const status = await consumeBoundedResponse(
        url,
        init,
        maxBytes,
        async (chunk) => {
            chunks.push(chunk);
        },
        {
            idleMs: timeoutMs,
            totalMs: timeoutMs,
            onResponse: (response) => {
                const etag = response.headers.get("etag");
                if (etag) headers.set("etag", etag);
            },
        },
        errors,
    );
    return new Response(status === 204 ? null : Buffer.concat(chunks), {
        status,
        headers,
    });
}

/**
 * File content into a private temporary directory, not an API-process
 * buffer. Every caller must call cleanup in finally, including when a
 * parser fails.
 */
export async function downloadToTemporaryFile(
    url: string | URL,
    init: RequestInit,
    limits: { downloadBytes: number; idleMs: number; totalMs: number },
    errors: BoundedHttpErrors,
    prefix: string,
): Promise<{ filename: string; cleanup: () => Promise<void> }> {
    const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
    const filename = path.join(directory, "content");
    const cleanup = () => rm(directory, { recursive: true, force: true });
    try {
        const file = await open(filename, "wx", 0o600);
        try {
            await consumeBoundedResponse(
                url,
                init,
                limits.downloadBytes,
                async (chunk) => {
                    // FileHandle.write may write fewer bytes than requested.
                    let offset = 0;
                    while (offset < chunk.byteLength) {
                        const { bytesWritten } = await file.write(
                            chunk,
                            offset,
                            chunk.byteLength - offset,
                        );
                        if (!bytesWritten)
                            throw new Error("No download write progress");
                        offset += bytesWritten;
                    }
                },
                { idleMs: limits.idleMs, totalMs: limits.totalMs, download: true },
                errors,
            );
        } finally {
            await file.close();
        }
        return { filename, cleanup };
    } catch (error) {
        await cleanup();
        throw error;
    }
}
