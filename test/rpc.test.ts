import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MIGRATIONS, type ScratchpadDocument, ScratchpadPrefsStore, ScratchpadStore } from "@arthurnw/scratchpad-core";
import { openNodeSqlite } from "@arthurnw/scratchpad-core/node-sqlite";
import type { Ctx, PiRoamPrincipal, SessionId } from "@earendil-works/pi-roam/v1";
import type { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import type { ScratchpadRpcOp } from "../rpc.ts";
import { createRpcDispatcher } from "../server-rpc.ts";

function makeFixture() {
	const db = openNodeSqlite(":memory:");
	for (const sql of MIGRATIONS) db.exec(sql);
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
		store,
		prefsStore,
		host,
		notify: (sessionId, source, doc: ScratchpadDocument | null) => {
			notifications.push({ sessionId, source, revision: doc?.revision ?? null });
		},
	});

	return { db, dispatch, ctx, notifications };
}

describe("createRpcDispatcher", () => {
	it("handles agent and user operations and emits notifications", async () => {
		const { db, dispatch, ctx, notifications } = makeFixture();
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

			await dispatch({ op: "clear", args: {} }, ctx);
			assert.equal(await dispatch({ op: "get", args: {} }, ctx), null);
			assert.equal(notifications.at(-1)?.revision, null);
			assert.equal(notifications.at(-1)?.source, "user");
		} finally {
			db.close();
		}
	});

	it("rejects malformed arguments at the RPC boundary", async () => {
		const { db, dispatch, ctx } = makeFixture();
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
				() => dispatch({ op: "unknownOp" as ScratchpadRpcOp, args: {} }, ctx),
				/unknown op "unknownOp"/,
			);
		} finally {
			db.close();
		}
	});
});
