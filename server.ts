// Server facet for anw.scratchpad: SQLite-backed ScratchpadStore (via Node's built-in node:sqlite),
// live cross-device sync via Chord's SessionScratchpad object, seeded ScratchpadToolsKind switches,
// and automatic cleanup when a session is permanently deleted (SessionRemoved).

import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import {
	type AcceptanceStatus,
	type AnnotationAnchor,
	type ChecklistStatus,
	type ChoiceUpdatePatch,
	formatCompactOutline,
	formatPendingUserUpdatesNotice,
	type InputValue,
	MIGRATIONS,
	type ScratchpadBlock,
	type ScratchpadDocument,
	type ScratchpadPrefsPatch,
	ScratchpadPrefsStore,
	ScratchpadStore,
	summarizeDocumentForAgent,
	type TaskPriority,
	type Tone,
} from "@arthurnw/scratchpad-core";
import { openNodeSqlite } from "@arthurnw/scratchpad-core/node-sqlite";
import {
	type Admission,
	type AdmitSelf,
	allow,
	contribute,
	defineFacet,
	deny,
	forbidden,
	invalid,
	type PiRoamPrincipal,
	type SessionId,
	until,
	type Watchable,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { callerKey, callerOfPrincipal, givesTo, ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { SAID_MAX, SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { SCRATCHPAD_SWITCHES, type ScratchpadSignal, ScratchpadToolsKind, SessionScratchpad } from "./contract.ts";
import { messages } from "./messages.ts";
import { scratchpadPlugin } from "./plugin.ts";

const ScratchpadSwitches = scratchpadPlugin.thingValue(
	ScratchpadToolsKind,
	"switches",
	switchesValue(SCRATCHPAD_SWITCHES),
);

const NOT_HERE: Admission<never> = deny("scratchpad: not present in this session", messages.message("notPresent"));
const PRESENT: Admission<Record<string, never>> = allow({});

function admitPresent(
	{ session }: { readonly session: SessionId },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<Record<string, never>>> {
	const answers = givesTo(self, session, callerOfPrincipal(principal));
	return self.derive([answers], ([given]) => (Object.hasOwn(given, session) ? PRESENT : NOT_HERE));
}

function defaultDbPath(): string {
	const xdg = process.env.XDG_CONFIG_HOME?.trim();
	const base = xdg || path.join(os.homedir(), ".config");
	return path.join(base, "pi", "scratchpad", "scratchpad.db");
}

function pendingNoticeOf(doc: ScratchpadDocument | null): string {
	if (!doc) return "";
	return formatPendingUserUpdatesNotice(doc) ?? "";
}

type SessionListener = (signal: ScratchpadSignal | null, notice: string) => void;

export default defineFacet((host, self) => {
	serveToolSwitches(host, ScratchpadToolsKind, SCRATCHPAD_SWITCHES, ScratchpadSwitches);

	const db = openNodeSqlite(defaultDbPath());
	for (const sql of MIGRATIONS) db.exec(sql);
	const store = new ScratchpadStore(db);
	const prefsStore = new ScratchpadPrefsStore();
	const listeners = new Map<string, Set<SessionListener>>();

	contribute(host, scratchpadPlugin.id("db-life"), (own) => {
		own.open(
			async () => db,
			(d) => {
				listeners.clear();
				d.close();
			},
		);
	});

	const notify = (sessionId: string, source: "agent" | "user", doc: ScratchpadDocument | null) => {
		const signal: ScratchpadSignal | null = doc
			? { revision: doc.revision, source, updatedAt: doc.updatedAt }
			: { revision: 0, source, updatedAt: new Date().toISOString() };
		const notice = pendingNoticeOf(doc);
		const set = listeners.get(sessionId);
		if (!set) return;
		for (const fn of set) fn(signal, notice);
	};

	self.contribute(SessionRemoved, async (session) => {
		store.delete(session);
		store.deletePersonalNotes(session);
		notify(session, "user", null);
	});

	host.serve(
		SessionScratchpad,
		({ session }, principal, _admitted, objSelf) => {
			const runtime = objSelf.registry(ServerRuntime);
			const initialDoc = store.get(session);
			const signal = objSelf.writable<ScratchpadSignal | null>(
				initialDoc ? { revision: initialDoc.revision, source: "agent", updatedAt: initialDoc.updatedAt } : null,
			);
			const pendingNotice = objSelf.writable<string>(pendingNoticeOf(initialDoc));

			const onUpdate: SessionListener = (nextSignal, nextNotice) => {
				signal.set(nextSignal);
				pendingNotice.set(nextNotice);
			};

			objSelf.open(
				async () => {
					let set = listeners.get(session);
					if (!set) {
						set = new Set();
						listeners.set(session, set);
					}
					set.add(onUpdate);
					return set;
				},
				(set) => {
					set.delete(onUpdate);
					if (set.size === 0) listeners.delete(session);
				},
			);

			const emit = (source: "agent" | "user", doc: ScratchpadDocument | null) => {
				notify(session, source, doc);
				return doc;
			};

			return {
				signal: objSelf.derive([signal], ([v]) => v),
				pendingNotice: objSelf.derive([pendingNotice], ([v]) => v),
				rpc: async ({ op, args }, ctx) => {
					const a = (args ?? {}) as Record<string, unknown>;
					switch (op) {
						case "get":
							return store.get(session);
						case "upsertBlock":
							return emit(
								"user",
								store.upsertBlock(session, {
									block: a.block as ScratchpadBlock,
									pageId: a.pageId as string | undefined,
									pageTitle: a.pageTitle as string | undefined,
									position: a.position as "start" | "end" | undefined,
									afterBlockId: a.afterBlockId as string | undefined,
								}),
							);
						case "removeBlock":
							return emit("user", store.removeBlock(session, String(a.blockId)));
						case "reorderBlocks":
							return emit(
								"user",
								store.reorderBlocks(session, a.blockIds as string[], a.pageId as string | undefined),
							);
						case "toggleChecklistItem":
							return emit(
								"user",
								store.toggleChecklistItem(
									session,
									String(a.blockId),
									String(a.itemId),
									a.status as ChecklistStatus,
								),
							);
						case "editChecklist":
							return emit("user", store.editChecklist(session, String(a.blockId), a.action as never));
						case "updateMarkdown":
							return emit(
								"user",
								store.updateMarkdownBlock(session, String(a.blockId), String(a.content ?? "")),
							);
						case "updateTableCell":
							return emit(
								"user",
								store.updateTableCell(
									session,
									String(a.blockId),
									Number(a.rowIndex),
									String(a.colKey),
									a.value as string | number | boolean | null,
								),
							);
						case "editTableRows":
							return emit("user", store.editTableRows(session, String(a.blockId), a.action as never));
						case "updateDecision":
							return emit(
								"user",
								store.updateDecision(
									session,
									String(a.blockId),
									a.patch as {
										weights?: Record<string, number>;
										selectedOptionId?: string | null;
									},
								),
							);
						case "updateChoice":
							return emit(
								"user",
								store.updateChoice(
									session,
									String(a.blockId),
									String(a.questionId),
									a.patch as ChoiceUpdatePatch,
								),
							);
						case "updateInputs":
							return emit(
								"user",
								store.updateInputs(session, String(a.blockId), a.values as Record<string, InputValue>),
							);
						case "moveBoardCard":
							return emit(
								"user",
								store.moveBoardCard(
									session,
									String(a.blockId),
									String(a.cardId),
									String(a.targetColumnId),
									a.targetIndex as number | undefined,
								),
							);
						case "updateAcceptanceStatus":
							return emit(
								"user",
								store.updateAcceptanceStatus(
									session,
									String(a.blockId),
									String(a.itemId),
									a.status as AcceptanceStatus,
								),
							);
						case "selectVariant":
							return emit(
								"user",
								store.selectVariant(session, String(a.blockId), (a.selectedId as string | null) ?? null),
							);
						case "updateHtmlState":
							return emit(
								"user",
								store.updateHtmlState(session, String(a.blockId), (a.state ?? {}) as Record<string, unknown>),
							);
						case "updateLayout":
							return emit(
								"user",
								store.updateLayout(
									session,
									String(a.layout ?? ""),
									a.meta as { summary?: string; before?: string; after?: string } | undefined,
								),
							);
						case "addAnnotation":
							return emit(
								"user",
								store.addAnnotation(session, {
									blockId: String(a.blockId),
									body: String(a.body ?? ""),
									author: "user",
									anchor: a.anchor as AnnotationAnchor | undefined,
									images: a.images as string[] | undefined,
								}),
							);
						case "updateAnnotation":
							return emit(
								"user",
								store.updateAnnotation(
									session,
									String(a.annotationId),
									a.patch as { body?: string; images?: string[] },
								),
							);
						case "updateAnnotationReply":
							return emit(
								"user",
								store.updateAnnotationReply(
									session,
									String(a.annotationId),
									String(a.replyId),
									a.patch as { body?: string; images?: string[] },
								),
							);
						case "resolveAnnotation":
							return emit("user", store.resolveAnnotation(session, String(a.annotationId), Boolean(a.resolved)));
						case "deleteAnnotation":
							return emit("user", store.deleteAnnotation(session, String(a.annotationId)));
						case "replyAnnotation":
							return emit(
								"user",
								store.replyToAnnotation(session, String(a.annotationId), {
									body: String(a.body ?? ""),
									author: "user",
									images: a.images as string[] | undefined,
								}),
							);
						case "clearPendingEdits":
							return emit("user", store.clearPendingEdits(session));
						case "clear": {
							store.delete(session);
							notify(session, "user", null);
							return { ok: true };
						}
						case "listRevisions":
							return store.listRevisions(session);
						case "restoreRevision":
							return emit("user", store.restoreRevision(session, Number(a.revision)));
						case "addTask":
							return emit(
								"user",
								store.addTask(
									session,
									a.input as {
										id?: string;
										title: string;
										detail?: string;
										status?: ChecklistStatus;
										column?: string;
										tag?: string;
										tone?: Tone;
										dueAt?: string;
										files?: string[];
										priority?: TaskPriority;
									},
								).doc,
							);
						case "updateTask":
							return emit("user", store.updateTask(session, String(a.taskId), a.patch as never));
						case "removeTask":
							return emit("user", store.removeTask(session, String(a.taskId)));
						case "reorderTasks":
							return emit("user", store.reorderTasks(session, a.taskIds as string[]));
						case "getPrefs":
							return prefsStore.get();
						case "updatePrefs":
							return prefsStore.update((a.patch ?? {}) as ScratchpadPrefsPatch);
						case "getPersonalNotes":
							return store.getPersonalNotes(session);
						case "savePersonalNotes":
							return store.savePersonalNotes(session, String(a.html ?? ""));
						case "sendToAgent": {
							if (principal.kind !== "person") throw forbidden("scratchpad: only a person sends messages");
							const text = String(a.text ?? "").trim();
							if (!text) return { ok: false };
							if (text.length > SAID_MAX) {
								throw invalid("args", `scratchpad: message exceeds ${SAID_MAX} characters`);
							}
							const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
							const lost = new AbortController();
							const watching = new AbortController();
							try {
								const sends = (now: { readonly ticks: readonly string[] } | null) =>
									now?.ticks.includes("send") === true;
								if (!sends(await until(access.answer, (now) => now !== undefined, ctx))) {
									throw forbidden("scratchpad: you may not send to this session's agent");
								}
								const stop = () => {
									if (!watching.signal.aborted) lost.abort();
								};
								void until(access.answer, (now) => !sends(now), withAbortSignal(watching.signal, ctx)).then(
									stop,
									stop,
								);
								await runtime.value.host.root(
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

						// --- Agent operations ---
						case "agentRead": {
							const doc = store.get(session);
							if (!doc) return { exists: false, summary: "No scratchpad exists for this session yet." };
							const notice = pendingNoticeOf(doc);
							if (a.markRead !== false) {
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
								document: a.full ? doc : undefined,
							};
						}
						case "agentSet": {
							const doc = store.setDoc(session, {
								title: a.title as string | undefined,
								subtitle: a.subtitle as string | undefined,
								blocks: (a.blocks ?? []) as ScratchpadBlock[],
								clearAnnotations: a.clearAnnotations as boolean | undefined,
							});
							emit("agent", doc);
							return { revision: doc.revision, title: doc.title, outline: formatCompactOutline(doc) };
						}
						case "agentUpsertBlock": {
							const doc = store.upsertBlock(session, {
								block: a.block as ScratchpadBlock,
								title: a.title as string | undefined,
								subtitle: a.subtitle as string | undefined,
								position: a.position as "start" | "end" | undefined,
								afterBlockId: a.afterBlockId as string | undefined,
								pageId: a.pageId as string | undefined,
								pageTitle: a.pageTitle as string | undefined,
							});
							emit("agent", doc);
							return { revision: doc.revision, outline: formatCompactOutline(doc) };
						}
						case "agentRemoveBlock": {
							const doc = store.removeBlock(session, String(a.blockId));
							emit("agent", doc);
							return { revision: doc?.revision ?? 0, removed: true };
						}
						case "agentClear": {
							store.delete(session);
							notify(session, "agent", null);
							return { cleared: true };
						}
						case "agentComment": {
							const doc = store.addAnnotation(session, {
								blockId: String(a.blockId),
								body: String(a.body ?? ""),
								author: "agent",
								anchor: a.anchor as AnnotationAnchor | undefined,
							});
							emit("agent", doc);
							return { revision: doc.revision };
						}
						case "agentReply": {
							const doc = store.replyToAnnotation(session, String(a.annotationId), {
								body: String(a.body ?? ""),
								author: "agent",
							});
							emit("agent", doc);
							return { revision: doc.revision };
						}
						default:
							throw invalid("args", `scratchpad: unknown op "${op}"`);
					}
				},
			};
		},
		{ admit: admitPresent },
	);
});
