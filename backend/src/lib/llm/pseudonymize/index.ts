// Pseudonymization of identifiers in the model layer. streamWithProvider and
// completeWithProvider route a request through here when it goes to a cloud
// model and either the deployment (PSEUDONYMIZE_IDENTIFIERS) or the
// workspace's data policy asks for it. The provider then sees [PESEL_1]
// where the documents and the conversation say 90010112345; everything the
// caller receives (streamed text, tool calls, the final answer) carries the
// real values again. See docs/data-policy.md.

import { dataPolicy } from "../../dataPolicy";
import { runsOnLocalModel } from "../modelPolicy";
import type {
  CompleteProviderParams,
  NormalizedToolCall,
  ProviderWebSearchEvent,
  StreamChatParams,
  StreamChatResult,
  UserApiKeys,
} from "../types";
import { PseudonymSession } from "./session";

export { findIdentifiers } from "./identifiers";
export type { IdentifierKind, IdentifierMatch } from "./identifiers";
export { PseudonymSession, StreamRestorer } from "./session";

/** Whether a request to `model` with `apiKeys` has its identifiers pseudonymized. */
export function pseudonymizesFor(model: string, apiKeys?: UserApiKeys | null): boolean {
  if (!dataPolicy().pseudonymizeIdentifiers && apiKeys?.pseudonymize !== true) return false;
  return !runsOnLocalModel(model);
}

/**
 * Tools that send their input to a public service outside the deployment
 * (a web search engine, a page fetch, the CourtListener API, the Sejm's ELI
 * database and SAOS). They get the
 * tokens as the model wrote them, never the real identifiers. Every other
 * tool runs inside Mike, or in a connector the organization installed, and
 * gets the real values it needs to find a document or edit a clause.
 *
 * The Polish register lookups (pl_registry_*) are deliberately not on this
 * list: a KRS or NIP lookup is useless with a token, and it sends the number
 * only to the public register that already holds it. Their answers come back
 * pseudonymized like every tool result.
 */
function sendsInputOutside(toolName: string): boolean {
  return (
    toolName === "web_search" ||
    toolName === "read_webpage" ||
    toolName.startsWith("courtlistener_") ||
    toolName.startsWith("pl_law_")
  );
}

function restoreWebSearchEvent(
  session: PseudonymSession,
  event: ProviderWebSearchEvent,
): ProviderWebSearchEvent {
  if (event.kind === "search_started" || event.kind === "search_finished") {
    return event.query === undefined ? event : { ...event, query: session.restore(event.query) };
  }
  return event;
}

/** The provider-facing copy of a stream request, and how to undo it for the caller. */
export function pseudonymizeStreamParams(params: StreamChatParams): {
  params: StreamChatParams;
  session: PseudonymSession;
  finish: (result: StreamChatResult) => StreamChatResult;
  flush: () => void;
} {
  const session = new PseudonymSession();

  // A cached source prefix stays a prefix only if pseudonymizing it alone
  // gives the start of the pseudonymized message; the same session assigns
  // the same tokens, so it does unless an identifier straddles the boundary.
  const prefixEnd = params.sourcePrefixLength;
  const prefix =
    prefixEnd && params.messages[0] ? session.pseudonymize(params.messages[0].content.slice(0, prefixEnd)) : null;
  const systemPrompt = session.pseudonymize(params.systemPrompt);
  const messages = params.messages.map((message) => ({
    ...message,
    content: session.pseudonymize(message.content),
    ...(message.reasoning !== undefined ? { reasoning: session.pseudonymize(message.reasoning) } : {}),
  }));
  const sourcePrefixLength =
    prefix !== null && messages[0]?.content.startsWith(prefix) ? prefix.length : undefined;

  const callbacks = params.callbacks;
  const content = callbacks?.onContentDelta
    ? session.streamRestorer(callbacks.onContentDelta)
    : null;
  const reasoning = callbacks?.onReasoningDelta
    ? session.streamRestorer(callbacks.onReasoningDelta)
    : null;
  const flush = () => {
    reasoning?.flush();
    content?.flush();
  };
  const restoreCall = (call: NormalizedToolCall): NormalizedToolCall =>
    sendsInputOutside(call.name) ? call : { ...call, input: session.restoreDeep(call.input) };

  const runTools = params.runTools;
  const followUp = params.followUp;
  const provider: StreamChatParams = {
    ...params,
    systemPrompt,
    messages,
    sourcePrefixLength,
    callbacks: callbacks && {
      ...callbacks,
      onContentDelta: content ? (text) => content.push(text) : undefined,
      onReasoningDelta: reasoning ? (text) => reasoning.push(text) : undefined,
      onReasoningBlockEnd: callbacks.onReasoningBlockEnd && (() => {
        reasoning?.flush();
        callbacks.onReasoningBlockEnd?.();
      }),
      onStopNotice: callbacks.onStopNotice && ((text) => {
        flush();
        callbacks.onStopNotice?.(text);
      }),
      onToolInputStart: callbacks.onToolInputStart && ((call) => {
        flush();
        callbacks.onToolInputStart?.(call);
      }),
      onToolCallStart: callbacks.onToolCallStart && ((call) => {
        flush();
        callbacks.onToolCallStart?.(restoreCall(call));
      }),
      onWebSearch: callbacks.onWebSearch && ((event) => {
        callbacks.onWebSearch?.(restoreWebSearchEvent(session, event));
      }),
    },
    runTools: runTools && (async (calls) => {
      const results = await runTools(calls.map(restoreCall));
      return results.map((result) => ({ ...result, content: session.pseudonymize(result.content) }));
    }),
    followUp: followUp && ((answer) => {
      const next = followUp(session.restore(answer));
      return next && { ...next, instruction: session.pseudonymize(next.instruction) };
    }),
  };

  return {
    params: provider,
    session,
    flush,
    finish: (result) => {
      flush();
      return { ...result, fullText: session.restore(result.fullText) };
    },
  };
}

/** Runs `stream` on the pseudonymized request and gives the caller real values back. */
export async function streamPseudonymized(
  params: StreamChatParams,
  stream: (params: StreamChatParams) => Promise<StreamChatResult>,
): Promise<StreamChatResult> {
  const prepared = pseudonymizeStreamParams(params);
  try {
    return prepared.finish(await stream(prepared.params));
  } catch (error) {
    // What has streamed so far is the caller's, even if the turn failed.
    prepared.flush();
    throw error;
  }
}

/** Runs `complete` on the pseudonymized prompt and restores the answer. */
export async function completePseudonymized(
  params: CompleteProviderParams,
  complete: (params: CompleteProviderParams) => Promise<string>,
): Promise<string> {
  const session = new PseudonymSession();
  const systemPrompt =
    params.systemPrompt === undefined ? undefined : session.pseudonymize(params.systemPrompt);
  const user = session.pseudonymize(params.user);
  return session.restore(await complete({ ...params, systemPrompt, user }));
}
