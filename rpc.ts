// Typed RPC contract shared by contract.ts, server-rpc.ts, worker.ts, and web.tsx.
// Derives argument and result shapes from @arthurnw/scratchpad-core so client, worker, and server cannot drift.

import type {
	AcceptanceStatus,
	AnnotationAnchor,
	ChecklistStatus,
	ChoiceUpdatePatch,
	InputValue,
	PersonalNotesRecord,
	ScratchpadBlock,
	ScratchpadDocument,
	ScratchpadPrefs,
	ScratchpadPrefsPatch,
	ScratchpadPrefsStore,
	ScratchpadRevisionSummary,
	ScratchpadStore,
	UpsertBlockInput,
} from "@arthurnw/scratchpad-core";

export type ChecklistEditAction = Parameters<ScratchpadStore["editChecklist"]>[2];
export type TableRowsAction = Parameters<ScratchpadStore["editTableRows"]>[2];
export type DecisionPatch = Parameters<ScratchpadStore["updateDecision"]>[2];
export type LayoutMeta = Parameters<ScratchpadStore["updateLayout"]>[2];
export type AnnotationPatch = Parameters<ScratchpadStore["updateAnnotation"]>[2];
export type AddTaskInput = Parameters<ScratchpadStore["addTask"]>[1];
export type UpdateTaskPatch = Parameters<ScratchpadStore["updateTask"]>[2];

export interface AgentReadResult {
	readonly exists: boolean;
	readonly revision?: number;
	readonly title?: string;
	readonly outline?: string;
	readonly summary: string;
	readonly pendingNotice?: string;
	readonly document?: ScratchpadDocument;
}

export interface ScratchpadRpcMap {
	// --- User / UI operations ---
	get: { args: Record<string, never>; result: ScratchpadDocument | null };
	upsertBlock: {
		args: {
			block: ScratchpadBlock;
			pageId?: string;
			pageTitle?: string;
			position?: "start" | "end";
			afterBlockId?: string;
		};
		result: ScratchpadDocument;
	};
	removeBlock: { args: { blockId: string }; result: ScratchpadDocument | null };
	reorderBlocks: { args: { blockIds: string[]; pageId?: string }; result: ScratchpadDocument };
	toggleChecklistItem: {
		args: { blockId: string; itemId: string; status: ChecklistStatus };
		result: ScratchpadDocument;
	};
	editChecklist: { args: { blockId: string; action: ChecklistEditAction }; result: ScratchpadDocument };
	updateMarkdown: { args: { blockId: string; content: string }; result: ScratchpadDocument };
	updateTableCell: {
		args: { blockId: string; rowIndex: number; colKey: string; value: string | number | boolean | null };
		result: ScratchpadDocument;
	};
	editTableRows: { args: { blockId: string; action: TableRowsAction }; result: ScratchpadDocument };
	updateDecision: { args: { blockId: string; patch: DecisionPatch }; result: ScratchpadDocument };
	updateChoice: {
		args: { blockId: string; questionId: string; patch: ChoiceUpdatePatch };
		result: ScratchpadDocument;
	};
	updateInputs: { args: { blockId: string; values: Record<string, InputValue> }; result: ScratchpadDocument };
	moveBoardCard: {
		args: { blockId: string; cardId: string; targetColumnId: string; targetIndex?: number };
		result: ScratchpadDocument;
	};
	updateAcceptanceStatus: {
		args: { blockId: string; itemId: string; status: AcceptanceStatus };
		result: ScratchpadDocument;
	};
	selectVariant: { args: { blockId: string; selectedId: string | null }; result: ScratchpadDocument };
	updateHtmlState: { args: { blockId: string; state: Record<string, unknown> }; result: ScratchpadDocument };
	updateLayout: { args: { layout: string; meta?: LayoutMeta }; result: ScratchpadDocument };
	addAnnotation: {
		args: { blockId: string; body: string; anchor?: AnnotationAnchor; images?: string[] };
		result: ScratchpadDocument;
	};
	updateAnnotation: { args: { annotationId: string; patch: AnnotationPatch }; result: ScratchpadDocument };
	updateAnnotationReply: {
		args: { annotationId: string; replyId: string; patch: AnnotationPatch };
		result: ScratchpadDocument;
	};
	resolveAnnotation: { args: { annotationId: string; resolved: boolean }; result: ScratchpadDocument };
	deleteAnnotation: { args: { annotationId: string }; result: ScratchpadDocument };
	replyAnnotation: { args: { annotationId: string; body: string; images?: string[] }; result: ScratchpadDocument };
	uploadNoteImage: { args: { dataUrl: string }; result: { path: string } };
	clearPendingEdits: { args: Record<string, never>; result: ScratchpadDocument | null };
	clear: { args: Record<string, never>; result: { ok: true } };
	listRevisions: { args: Record<string, never>; result: ScratchpadRevisionSummary[] };
	restoreRevision: { args: { revision: number }; result: ScratchpadDocument };
	addTask: { args: { input: AddTaskInput }; result: ScratchpadDocument };
	updateTask: { args: { taskId: string; patch: UpdateTaskPatch }; result: ScratchpadDocument };
	removeTask: { args: { taskId: string }; result: ScratchpadDocument };
	reorderTasks: { args: { taskIds: string[] }; result: ScratchpadDocument };
	getPrefs: { args: Record<string, never>; result: ReturnType<ScratchpadPrefsStore["get"]> & ScratchpadPrefs };
	updatePrefs: { args: { patch: ScratchpadPrefsPatch }; result: ScratchpadPrefs };
	getPersonalNotes: { args: Record<string, never>; result: PersonalNotesRecord };
	savePersonalNotes: { args: { html: string }; result: PersonalNotesRecord };
	sendToAgent: { args: { text: string }; result: { ok: boolean } };

	// --- Agent operations ---
	agentRead: { args: { full?: boolean; markRead?: boolean }; result: AgentReadResult };
	agentSet: {
		args: { title?: string; subtitle?: string; blocks: unknown[]; clearAnnotations?: boolean };
		result: { revision: number; title: string; outline: string };
	};
	agentUpsertBlock: {
		args: Omit<UpsertBlockInput, "block"> & { block: unknown };
		result: { revision: number; outline: string };
	};
	agentRemoveBlock: { args: { blockId: string }; result: { revision: number; removed: true } };
	agentClear: { args: Record<string, never>; result: { cleared: true } };
	agentComment: {
		args: { blockId: string; body: string; anchor?: unknown };
		result: { revision: number };
	};
	agentReply: { args: { annotationId: string; body: string }; result: { revision: number } };
}

export type ScratchpadRpcOp = keyof ScratchpadRpcMap;
export type RpcArgs<Op extends ScratchpadRpcOp> = ScratchpadRpcMap[Op]["args"];
export type RpcResult<Op extends ScratchpadRpcOp> = ScratchpadRpcMap[Op]["result"];

export const SCRATCHPAD_RPC_OPS = [
	"get",
	"upsertBlock",
	"removeBlock",
	"reorderBlocks",
	"toggleChecklistItem",
	"editChecklist",
	"updateMarkdown",
	"updateTableCell",
	"editTableRows",
	"updateDecision",
	"updateChoice",
	"updateInputs",
	"moveBoardCard",
	"updateAcceptanceStatus",
	"selectVariant",
	"updateHtmlState",
	"updateLayout",
	"addAnnotation",
	"updateAnnotation",
	"updateAnnotationReply",
	"resolveAnnotation",
	"deleteAnnotation",
	"replyAnnotation",
	"uploadNoteImage",
	"clearPendingEdits",
	"clear",
	"listRevisions",
	"restoreRevision",
	"addTask",
	"updateTask",
	"removeTask",
	"reorderTasks",
	"getPrefs",
	"updatePrefs",
	"getPersonalNotes",
	"savePersonalNotes",
	"sendToAgent",
	"agentRead",
	"agentSet",
	"agentUpsertBlock",
	"agentRemoveBlock",
	"agentClear",
	"agentComment",
	"agentReply",
] as const satisfies readonly ScratchpadRpcOp[];

// Compile-time check that SCRATCHPAD_RPC_OPS covers every key of ScratchpadRpcMap.
type _MissingOp = Exclude<ScratchpadRpcOp, (typeof SCRATCHPAD_RPC_OPS)[number]>;
const _allOpsCovered: _MissingOp extends never ? true : never = true;
void _allOpsCovered;
