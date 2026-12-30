// Server-side RPC dispatcher for SessionScratchpad: validates incoming arguments at the boundary,
// dispatches every ScratchpadRpcOp via an exhaustive handler map, and handles sendToAgent authorization.

import { randomUUID } from "node:crypto";
import {
	type AcceptanceStatus,
	AcceptanceStatusSchema,
	type AnnotationAnchor,
	type ChecklistStatus,
	ChecklistStatusSchema,
	type ChoiceUpdatePatch,
	formatCompactOutline,
	formatPendingUserUpdatesNotice,
	type InputValue,
	type ScratchpadBlock,
	type ScratchpadDocument,
	type ScratchpadPrefsPatch,
	type ScratchpadPrefsStore,
	type ScratchpadStore,
	saveNoteImageDataUrl,
	summarizeDocumentForAgent,
} from "@arthurnw/scratchpad-core";
import {
	type Ctx,
	forbidden,
	invalid,
	type PiRoamPrincipal,
	type SessionId,
	until,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { callerKey, type ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { SAID_MAX, SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import type {
	AddTaskInput,
	AnnotationPatch,
	ChecklistEditAction,
	DecisionPatch,
	LayoutMeta,
	RpcResult,
	ScratchpadRpcOp,
	TableRowsAction,
	UpdateTaskPatch,
} from "./rpc.ts";

export function pendingNoticeOf(doc: ScratchpadDocument | null): string {
	if (!doc) return "";
	return formatPendingUserUpdatesNotice(doc) ?? "";
}

function asArgsRecord(raw: unknown): Record<string, unknown> {
	if (raw === undefined || raw === null) return {};
	if (typeof raw !== "object" || Array.isArray(raw)) {
		throw invalid("args", "scratchpad: args must be an object");
	}
	return raw as Record<string, unknown>;
}

function requireNonEmptyString(a: Record<string, unknown>, key: string): string {
	const v = a[key];
	if (typeof v !== "string" || v.length === 0) {
		throw invalid("args", `scratchpad: "${key}" must be a non-empty string`);
	}
	return v;
}

function optionalString(a: Record<string, unknown>, key: string): string | undefined {
	const v = a[key];
	if (v === undefined) return undefined;
	if (typeof v !== "string") {
		throw invalid("args", `scratchpad: "${key}" must be a string`);
	}
	return v;
}

function optionalNullableString(a: Record<string, unknown>, key: string): string | null {
	const v = a[key];
	if (v === undefined || v === null) return null;
	if (typeof v !== "string") {
		throw invalid("args", `scratchpad: "${key}" must be a string or null`);
	}
	return v;
}

function requireFiniteNumber(a: Record<string, unknown>, key: string): number {
	const v = a[key];
	if (typeof v !== "number" || !Number.isFinite(v)) {
		throw invalid("args", `scratchpad: "${key}" must be a finite number`);
	}
	return v;
}

function optionalFiniteNumber(a: Record<string, unknown>, key: string): number | undefined {
	return a[key] === undefined ? undefined : requireFiniteNumber(a, key);
}

function requireBoolean(a: Record<string, unknown>, key: string): boolean {
	const v = a[key];
	if (typeof v !== "boolean") {
		throw invalid("args", `scratchpad: "${key}" must be a boolean`);
	}
	return v;
}

function optionalBoolean(a: Record<string, unknown>, key: string): boolean | undefined {
	return a[key] === undefined ? undefined : requireBoolean(a, key);
}

function requireStringArray(a: Record<string, unknown>, key: string): string[] {
	const v = a[key];
	if (!Array.isArray(v) || !v.every((item) => typeof item === "string")) {
		throw invalid("args", `scratchpad: "${key}" must be an array of strings`);
	}
	return v;
}

function optionalStringArray(a: Record<string, unknown>, key: string): string[] | undefined {
	return a[key] === undefined ? undefined : requireStringArray(a, key);
}

function requireRecord(a: Record<string, unknown>, key: string): Record<string, unknown> {
	const v = a[key];
	if (typeof v !== "object" || v === null || Array.isArray(v)) {
		throw invalid("args", `scratchpad: "${key}" must be an object`);
	}
	return v as Record<string, unknown>;
}

function optionalRecord(a: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
	return a[key] === undefined ? undefined : requireRecord(a, key);
}

function requireChecklistStatus(a: Record<string, unknown>): ChecklistStatus {
	const parsed = ChecklistStatusSchema.safeParse(a.status);
	if (!parsed.success) {
		throw invalid("args", `scratchpad: "status" must be one of ${ChecklistStatusSchema.options.join(", ")}`);
	}
	return parsed.data;
}

function requireAcceptanceStatus(a: Record<string, unknown>): AcceptanceStatus {
	const parsed = AcceptanceStatusSchema.safeParse(a.status);
	if (!parsed.success) {
		throw invalid("args", `scratchpad: "status" must be one of ${AcceptanceStatusSchema.options.join(", ")}`);
	}
	return parsed.data;
}

function optionalPosition(a: Record<string, unknown>): "start" | "end" | undefined {
	const v = a.position;
	if (v === undefined) return undefined;
	if (v !== "start" && v !== "end") {
		throw invalid("args", 'scratchpad: "position" must be "start" or "end"');
	}
	return v;
}

function requireTableCellValue(a: Record<string, unknown>): string | number | boolean | null {
	const v = a.value;
	if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
		return v;
	}
	throw invalid("args", 'scratchpad: "value" must be a string, number, boolean, or null');
}

type ServerRuntimeHost = ServerRuntime["host"];

async function sendToAgent(
	session: SessionId,
	principal: PiRoamPrincipal,
	host: ServerRuntimeHost,
	rawText: string,
	ctx: Ctx,
): Promise<{ ok: boolean }> {
	if (principal.kind !== "person") throw forbidden("scratchpad: only a person sends messages");
	const text = rawText.trim();
	if (!text) return { ok: false };
	if (text.length > SAID_MAX) {
		throw invalid("args", `scratchpad: message exceeds ${SAID_MAX} characters`);
	}
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	const lost = new AbortController();
	const watching = new AbortController();
	try {
		const sends = (now: { readonly ticks: readonly string[] } | null) => now?.ticks.includes("send") === true;
		if (!sends(await until(access.answer, (now) => now !== undefined, ctx))) {
			throw forbidden("scratchpad: you may not send to this session's agent");
		}
		const stop = () => {
			if (!watching.signal.aborted) lost.abort();
		};
		void until(access.answer, (now) => !sends(now), withAbortSignal(watching.signal, ctx)).then(stop, stop);
		await host.root(
			async (root) =>
				(await root.get(SessionControl, { session })).send(
					{
						text,
						author: { kind: "person", person: principal.person, name: principal.name },
						requestId: `scratchpad:${randomUUID()}`,
						whenBusy: "followUp",
					},
					root,
				),
			withAbortSignal(lost.signal, ctx),
		);
	} finally {
		watching.abort();
		access.release();
	}
	return { ok: true };
}

type RpcHandlerMap = {
	[K in ScratchpadRpcOp]: (a: Record<string, unknown>, ctx: Ctx) => RpcResult<K> | Promise<RpcResult<K>>;
};

export interface RpcDispatcherDeps {
	readonly session: SessionId;
	readonly principal: PiRoamPrincipal;
	readonly dataDir: string;
	readonly store: ScratchpadStore;
	readonly prefsStore: ScratchpadPrefsStore;
	readonly host: ServerRuntimeHost;
	readonly notify: (sessionId: string, source: "agent" | "user", doc: ScratchpadDocument | null) => void;
}

export function createRpcDispatcher({
	session,
	principal,
	dataDir,
	store,
	prefsStore,
	host,
	notify,
}: RpcDispatcherDeps) {
	const emit = <T extends ScratchpadDocument | null>(source: "agent" | "user", doc: T): T => {
		notify(session, source, doc);
		return doc;
	};

	const handlers: RpcHandlerMap = {
		// --- User / UI operations ---
		get: () => store.get(session),
		upsertBlock: (a) =>
			emit(
				"user",
				store.upsertBlock(session, {
					block: requireRecord(a, "block") as unknown as ScratchpadBlock,
					pageId: optionalString(a, "pageId"),
					pageTitle: optionalString(a, "pageTitle"),
					position: optionalPosition(a),
					afterBlockId: optionalString(a, "afterBlockId"),
				}),
			),
		removeBlock: (a) => emit("user", store.removeBlock(session, requireNonEmptyString(a, "blockId"))),
		reorderBlocks: (a) =>
			emit("user", store.reorderBlocks(session, requireStringArray(a, "blockIds"), optionalString(a, "pageId"))),
		toggleChecklistItem: (a) =>
			emit(
				"user",
				store.toggleChecklistItem(
					session,
					requireNonEmptyString(a, "blockId"),
					requireNonEmptyString(a, "itemId"),
					requireChecklistStatus(a),
				),
			),
		editChecklist: (a) =>
			emit(
				"user",
				store.editChecklist(
					session,
					requireNonEmptyString(a, "blockId"),
					requireRecord(a, "action") as unknown as ChecklistEditAction,
				),
			),
		updateMarkdown: (a) =>
			emit(
				"user",
				store.updateMarkdownBlock(session, requireNonEmptyString(a, "blockId"), optionalString(a, "content") ?? ""),
			),
		updateTableCell: (a) =>
			emit(
				"user",
				store.updateTableCell(
					session,
					requireNonEmptyString(a, "blockId"),
					requireFiniteNumber(a, "rowIndex"),
					requireNonEmptyString(a, "colKey"),
					requireTableCellValue(a),
				),
			),
		editTableRows: (a) =>
			emit(
				"user",
				store.editTableRows(
					session,
					requireNonEmptyString(a, "blockId"),
					requireRecord(a, "action") as unknown as TableRowsAction,
				),
			),
		updateDecision: (a) =>
			emit(
				"user",
				store.updateDecision(
					session,
					requireNonEmptyString(a, "blockId"),
					requireRecord(a, "patch") as DecisionPatch,
				),
			),
		updateChoice: (a) =>
			emit(
				"user",
				store.updateChoice(
					session,
					requireNonEmptyString(a, "blockId"),
					requireNonEmptyString(a, "questionId"),
					requireRecord(a, "patch") as ChoiceUpdatePatch,
				),
			),
		updateInputs: (a) =>
			emit(
				"user",
				store.updateInputs(
					session,
					requireNonEmptyString(a, "blockId"),
					requireRecord(a, "values") as Record<string, InputValue>,
				),
			),
		moveBoardCard: (a) =>
			emit(
				"user",
				store.moveBoardCard(
					session,
					requireNonEmptyString(a, "blockId"),
					requireNonEmptyString(a, "cardId"),
					requireNonEmptyString(a, "targetColumnId"),
					optionalFiniteNumber(a, "targetIndex"),
				),
			),
		updateAcceptanceStatus: (a) =>
			emit(
				"user",
				store.updateAcceptanceStatus(
					session,
					requireNonEmptyString(a, "blockId"),
					requireNonEmptyString(a, "itemId"),
					requireAcceptanceStatus(a),
				),
			),
		selectVariant: (a) =>
			emit(
				"user",
				store.selectVariant(session, requireNonEmptyString(a, "blockId"), optionalNullableString(a, "selectedId")),
			),
		updateHtmlState: (a) =>
			emit(
				"user",
				store.updateHtmlState(session, requireNonEmptyString(a, "blockId"), optionalRecord(a, "state") ?? {}),
			),
		updateLayout: (a) =>
			emit(
				"user",
				store.updateLayout(
					session,
					optionalString(a, "layout") ?? "",
					optionalRecord(a, "meta") as LayoutMeta | undefined,
				),
			),
		addAnnotation: (a) =>
			emit(
				"user",
				store.addAnnotation(session, {
					blockId: requireNonEmptyString(a, "blockId"),
					body: optionalString(a, "body") ?? "",
					author: "user",
					anchor: optionalRecord(a, "anchor") as AnnotationAnchor | undefined,
					images: optionalStringArray(a, "images"),
				}),
			),
		updateAnnotation: (a) =>
			emit(
				"user",
				store.updateAnnotation(
					session,
					requireNonEmptyString(a, "annotationId"),
					requireRecord(a, "patch") as AnnotationPatch,
				),
			),
		updateAnnotationReply: (a) =>
			emit(
				"user",
				store.updateAnnotationReply(
					session,
					requireNonEmptyString(a, "annotationId"),
					requireNonEmptyString(a, "replyId"),
					requireRecord(a, "patch") as AnnotationPatch,
				),
			),
		resolveAnnotation: (a) =>
			emit(
				"user",
				store.resolveAnnotation(session, requireNonEmptyString(a, "annotationId"), requireBoolean(a, "resolved")),
			),
		deleteAnnotation: (a) => emit("user", store.deleteAnnotation(session, requireNonEmptyString(a, "annotationId"))),
		replyAnnotation: (a) =>
			emit(
				"user",
				store.replyToAnnotation(session, requireNonEmptyString(a, "annotationId"), {
					body: optionalString(a, "body") ?? "",
					author: "user",
					images: optionalStringArray(a, "images"),
				}),
			),
		uploadNoteImage: (a) => {
			try {
				return saveNoteImageDataUrl(dataDir, session, requireNonEmptyString(a, "dataUrl"));
			} catch (err) {
				throw invalid("args", err instanceof Error ? err.message : "scratchpad: invalid note image");
			}
		},
		clearPendingEdits: () => emit("user", store.clearPendingEdits(session)),
		clear: () => {
			store.delete(session);
			notify(session, "user", null);
			return { ok: true };
		},
		listRevisions: () => store.listRevisions(session),
		restoreRevision: (a) => emit("user", store.restoreRevision(session, requireFiniteNumber(a, "revision"))),
		addTask: (a) => emit("user", store.addTask(session, requireRecord(a, "input") as unknown as AddTaskInput).doc),
		updateTask: (a) =>
			emit(
				"user",
				store.updateTask(
					session,
					requireNonEmptyString(a, "taskId"),
					requireRecord(a, "patch") as unknown as UpdateTaskPatch,
				),
			),
		removeTask: (a) => emit("user", store.removeTask(session, requireNonEmptyString(a, "taskId"))),
		reorderTasks: (a) => emit("user", store.reorderTasks(session, requireStringArray(a, "taskIds"))),
		getPrefs: () => prefsStore.get(),
		updatePrefs: (a) => prefsStore.update((optionalRecord(a, "patch") ?? {}) as ScratchpadPrefsPatch),
		getPersonalNotes: () => store.getPersonalNotes(session),
		savePersonalNotes: (a) => store.savePersonalNotes(session, optionalString(a, "html") ?? ""),
		sendToAgent: (a, ctx) => sendToAgent(session, principal, host, optionalString(a, "text") ?? "", ctx),

		// --- Agent operations ---
		agentRead: (a) => {
			const doc = store.get(session);
			if (!doc) return { exists: false, summary: "No scratchpad exists for this session yet." };
			const notice = pendingNoticeOf(doc);
			if (optionalBoolean(a, "markRead") !== false) {
				const cleared = store.markAgentRead(session);
				if (cleared) notify(session, "agent", cleared);
			}
			return {
				exists: true,
				revision: doc.revision,
				title: doc.title,
				outline: formatCompactOutline(doc),
				summary: summarizeDocumentForAgent(doc),
				pendingNotice: notice,
				document: optionalBoolean(a, "full") ? doc : undefined,
			};
		},
		agentSet: (a) => {
			const blocks = a.blocks ?? [];
			if (!Array.isArray(blocks)) {
				throw invalid("args", 'scratchpad: "blocks" must be an array');
			}
			const doc = store.setDoc(session, {
				title: optionalString(a, "title"),
				subtitle: optionalString(a, "subtitle"),
				blocks: blocks as ScratchpadBlock[],
				clearAnnotations: optionalBoolean(a, "clearAnnotations"),
			});
			emit("agent", doc);
			return { revision: doc.revision, title: doc.title, outline: formatCompactOutline(doc) };
		},
		agentUpsertBlock: (a) => {
			const doc = store.upsertBlock(session, {
				block: requireRecord(a, "block") as unknown as ScratchpadBlock,
				title: optionalString(a, "title"),
				subtitle: optionalString(a, "subtitle"),
				position: optionalPosition(a),
				afterBlockId: optionalString(a, "afterBlockId"),
				pageId: optionalString(a, "pageId"),
				pageTitle: optionalString(a, "pageTitle"),
			});
			emit("agent", doc);
			return { revision: doc.revision, outline: formatCompactOutline(doc) };
		},
		agentRemoveBlock: (a) => {
			const doc = store.removeBlock(session, requireNonEmptyString(a, "blockId"));
			emit("agent", doc);
			return { revision: doc?.revision ?? 0, removed: true };
		},
		agentClear: () => {
			store.delete(session);
			notify(session, "agent", null);
			return { cleared: true };
		},
		agentComment: (a) => {
			const doc = store.addAnnotation(session, {
				blockId: requireNonEmptyString(a, "blockId"),
				body: optionalString(a, "body") ?? "",
				author: "agent",
				anchor: optionalRecord(a, "anchor") as AnnotationAnchor | undefined,
			});
			emit("agent", doc);
			return { revision: doc.revision };
		},
		agentReply: (a) => {
			const doc = store.replyToAnnotation(session, requireNonEmptyString(a, "annotationId"), {
				body: optionalString(a, "body") ?? "",
				author: "agent",
			});
			emit("agent", doc);
			return { revision: doc.revision };
		},
	};

	return async ({ op, args }: { readonly op: ScratchpadRpcOp; readonly args: unknown }, ctx: Ctx) => {
		if (!Object.hasOwn(handlers, op)) {
			throw invalid("args", `scratchpad: unknown op "${op}"`);
		}
		return handlers[op](asArgsRecord(args), ctx);
	};
}
