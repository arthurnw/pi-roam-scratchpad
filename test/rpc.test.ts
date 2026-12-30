import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	countPendingUserUpdates,
	MIGRATIONS,
	readNoteImageFile,
	type ScratchpadDocument,
	ScratchpadPrefsStore,
	ScratchpadStore,
} from "@arthurnw/scratchpad-core";
import { openNodeSqlite } from "@arthurnw/scratchpad-core/node-sqlite";
import type { Ctx, PiRoamPrincipal, SessionId } from "@earendil-works/pi-roam/v1";
import type { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { loadOrCreateImageSecret, signSessionImageToken, verifySessionImageToken } from "../image-auth.ts";
import { noteImageRelPath, noteImageUrl } from "../routes.ts";
import type { ScratchpadRpcOp } from "../rpc.ts";
import { createRpcDispatcher } from "../server-rpc.ts";

function makeFixture() {
	const db = openNodeSqlite(":memory:");
	for (const sql of MIGRATIONS) db.exec(sql);
	const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sp-rpc-test-"));
	const store = new ScratchpadStore(db);
	const prefsStore = new ScratchpadPrefsStore();
	const notifications: Array<{ sessionId: string; source: "agent" | "user"; revision: number | null }> = [];
	const session = "session-test-1" as SessionId;
	const principal = { kind: "person", person: "p-1", name: "Tester" } as unknown as PiRoamPrincipal;
	const host = {} as ServerRuntime["host"];
	const ctx = {} as Ctx;

	const dispatch = createRpcDispatcher({
		session,
		principal,
		dataDir,
		store,
		prefsStore,
		host,
		notify: (sessionId, source, doc: ScratchpadDocument | null) => {
			notifications.push({ sessionId, source, revision: doc?.revision ?? null });
		},
	});

	const cleanup = () => {
		db.close();
		fs.rmSync(dataDir, { recursive: true, force: true });
	};

	return { db, dataDir, dispatch, ctx, notifications, cleanup };
}

describe("createRpcDispatcher", () => {
	it("handles agent and user operations and emits notifications", async () => {
		const { dataDir, dispatch, ctx, notifications, cleanup } = makeFixture();
		try {
			const emptyRead = await dispatch({ op: "agentRead", args: {} }, ctx);
			assert.deepEqual(emptyRead, {
				exists: false,
				summary: "No scratchpad exists for this session yet.",
			});

			const setResult = (await dispatch(
				{
					op: "agentSet",
					args: {
						title: "Plan",
						blocks: [{ id: "b1", type: "markdown", content: "Initial" }],
					},
				},
				ctx,
			)) as { revision: number; title: string };
			assert.equal(setResult.revision, 1);
			assert.equal(setResult.title, "Plan");

			const updated = (await dispatch(
				{ op: "updateMarkdown", args: { blockId: "b1", content: "Edited" } },
				ctx,
			)) as ScratchpadDocument;
			assert.equal(updated.revision, 2);

			const fullRead = (await dispatch({ op: "agentRead", args: { full: true } }, ctx)) as {
				exists: boolean;
				revision: number;
				document?: ScratchpadDocument;
			};
			assert.equal(fullRead.exists, true);
			assert.equal(fullRead.revision, 2);
			assert.equal(fullRead.document?.blocks.length, 1);

			await dispatch({ op: "savePersonalNotes", args: { html: "<p>note</p>" } }, ctx);
			const notes = (await dispatch({ op: "getPersonalNotes", args: {} }, ctx)) as { html: string };
			assert.equal(notes.html, "<p>note</p>");

			const pngDataUrl =
				"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==";
			const uploaded = (await dispatch({ op: "uploadNoteImage", args: { dataUrl: pngDataUrl } }, ctx)) as {
				path: string;
			};
			assert.match(uploaded.path, /^note-images\/session-test-1\/[a-f0-9-]+\.png$/);
			const stored = readNoteImageFile(dataDir, uploaded.path);
			assert.ok(stored !== null && stored.mime === "image/png" && stored.bytes.byteLength > 0);

			await dispatch({ op: "clear", args: {} }, ctx);
			assert.equal(await dispatch({ op: "get", args: {} }, ctx), null);
			assert.equal(notifications.at(-1)?.revision, null);
			assert.equal(notifications.at(-1)?.source, "user");
		} finally {
			cleanup();
		}
	});

	it("rejects malformed arguments at the RPC boundary", async () => {
		const { dispatch, ctx, cleanup } = makeFixture();
		try {
			await assert.rejects(() => dispatch({ op: "get", args: "not-an-object" }, ctx), /args must be an object/);
			await assert.rejects(
				() => dispatch({ op: "removeBlock", args: {} }, ctx),
				/"blockId" must be a non-empty string/,
			);
			await assert.rejects(
				() =>
					dispatch({ op: "updateTableCell", args: { blockId: "t1", rowIndex: "0", colKey: "a", value: 1 } }, ctx),
				/"rowIndex" must be a finite number/,
			);
			await assert.rejects(
				() => dispatch({ op: "reorderBlocks", args: { blockIds: [1, 2] } }, ctx),
				/"blockIds" must be an array of strings/,
			);
			await assert.rejects(
				() => dispatch({ op: "upsertBlock", args: { block: { id: "b1" }, position: "middle" } }, ctx),
				/"position" must be "start" or "end"/,
			);
			await assert.rejects(
				() => dispatch({ op: "uploadNoteImage", args: { dataUrl: "not-a-data-url" } }, ctx),
				/Unsupported image format/,
			);
			await assert.rejects(
				() =>
					dispatch({ op: "toggleChecklistItem", args: { blockId: "c1", itemId: "i1", status: "invalid" } }, ctx),
				/"status" must be one of/,
			);
			await assert.rejects(
				() =>
					dispatch(
						{ op: "updateAcceptanceStatus", args: { blockId: "a1", itemId: "i1", status: "invalid" } },
						ctx,
					),
				/"status" must be one of/,
			);
			await assert.rejects(
				() => dispatch({ op: "unknownOp" as ScratchpadRpcOp, args: {} }, ctx),
				/unknown op "unknownOp"/,
			);
		} finally {
			cleanup();
		}
	});

	it("maps note-image storage paths and HTTP URLs consistently", () => {
		const rel = noteImageRelPath("sess-1", "img.png");
		assert.equal(rel, "note-images/sess-1/img.png");
		assert.equal(noteImageUrl(rel), "/_anw_scratchpad/note-image/sess-1/img.png");
		assert.equal(noteImageUrl(rel, "tok123"), "/_anw_scratchpad/note-image/sess-1/img.png?t=tok123");
		assert.equal(noteImageUrl("https://example.com/x.png", "tok123"), "https://example.com/x.png");
	});

	it("counts only unsent user edits/annotations and clears on clearPendingEdits and agentReply", async () => {
		const { dispatch, ctx, cleanup } = makeFixture();
		try {
			await dispatch(
				{
					op: "agentSet",
					args: {
						title: "Test",
						blocks: [{ id: "b1", type: "markdown", content: "Body" }],
					},
				},
				ctx,
			);

			// Agent comment does not increment Send count
			await dispatch({ op: "agentComment", args: { blockId: "b1", body: "Agent note" } }, ctx);
			let doc = (await dispatch({ op: "get", args: {} }, ctx)) as ScratchpadDocument;
			assert.equal(countPendingUserUpdates(doc), 0);

			// User annotation increments Send count to 1
			doc = (await dispatch(
				{ op: "addAnnotation", args: { blockId: "b1", body: "User note" } },
				ctx,
			)) as ScratchpadDocument;
			assert.equal(countPendingUserUpdates(doc), 1);
			const userNoteId = doc.annotations.find((a) => a.author === "user")?.id;
			assert.ok(userNoteId);

			// Agent reply clears pending state on that thread
			await dispatch({ op: "agentReply", args: { annotationId: userNoteId, body: "Handled" } }, ctx);
			doc = (await dispatch({ op: "get", args: {} }, ctx)) as ScratchpadDocument;
			assert.equal(countPendingUserUpdates(doc), 0);

			// User reply increments Send count back to 1
			doc = (await dispatch(
				{ op: "replyAnnotation", args: { annotationId: userNoteId, body: "One more thing" } },
				ctx,
			)) as ScratchpadDocument;
			assert.equal(countPendingUserUpdates(doc), 1);

			// Clicking Send calls clearPendingEdits and resets count to 0 even when pendingEdits is empty
			doc = (await dispatch({ op: "clearPendingEdits", args: {} }, ctx)) as ScratchpadDocument;
			assert.equal(countPendingUserUpdates(doc), 0);

			// Subsequent agent upsertBlock does not resurrect already-sent annotations
			await dispatch(
				{ op: "agentUpsertBlock", args: { block: { id: "b2", type: "markdown", content: "More" } } },
				ctx,
			);
			doc = (await dispatch({ op: "get", args: {} }, ctx)) as ScratchpadDocument;
			assert.equal(countPendingUserUpdates(doc), 0);
		} finally {
			cleanup();
		}
	});

	it("signs and verifies per-session note-image tokens with persisted secret", () => {
		const { dataDir, cleanup } = makeFixture();
		try {
			const secret1 = loadOrCreateImageSecret(dataDir);
			const secret2 = loadOrCreateImageSecret(dataDir);
			assert.deepEqual(secret1, secret2);

			const tokenA = signSessionImageToken(secret1, "sess-a");
			assert.ok(tokenA.length > 0);
			assert.equal(verifySessionImageToken(secret2, "sess-a", tokenA), true);
			assert.equal(verifySessionImageToken(secret2, "sess-b", tokenA), false);
			assert.equal(verifySessionImageToken(secret2, "sess-a", `${tokenA}x`), false);
			assert.equal(verifySessionImageToken(secret2, "sess-a", null), false);
			assert.equal(verifySessionImageToken(secret2, "sess-a", ""), false);
		} finally {
			cleanup();
		}
	});
});
