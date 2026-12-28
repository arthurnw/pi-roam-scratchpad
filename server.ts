// Server facet for anw.scratchpad: SQLite-backed ScratchpadStore (via Node's built-in node:sqlite),
// live cross-device sync via Chord's SessionScratchpad object, seeded ScratchpadToolsKind switches,
// and automatic cleanup when a session is permanently deleted (SessionRemoved).

import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { MIGRATIONS, type ScratchpadDocument, ScratchpadPrefsStore, ScratchpadStore } from "@arthurnw/scratchpad-core";
import { openNodeSqlite } from "@arthurnw/scratchpad-core/node-sqlite";
import {
	type Admission,
	type AdmitSelf,
	allow,
	contribute,
	defineFacet,
	deny,
	type PiRoamPrincipal,
	type SessionId,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { callerOfPrincipal, givesTo, Http, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { SCRATCHPAD_SWITCHES, type ScratchpadSignal, ScratchpadToolsKind, SessionScratchpad } from "./contract.ts";
import { messages } from "./messages.ts";
import { scratchpadPlugin } from "./plugin.ts";
import { createRpcDispatcher, pendingNoticeOf } from "./server-rpc.ts";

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

const MERMAID_SCRIPT_PATH = "/_anw_scratchpad/mermaid.min.js";
const serverRequire = createRequire(import.meta.url);
let mermaidBytesPromise: Promise<Uint8Array> | null = null;

function loadMermaidBundle(): Promise<Uint8Array> {
	if (!mermaidBytesPromise) {
		const filePath = serverRequire.resolve("mermaid/dist/mermaid.min.js");
		mermaidBytesPromise = readFile(filePath).then(
			(buf) => new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
			(err) => {
				mermaidBytesPromise = null;
				throw err;
			},
		);
	}
	return mermaidBytesPromise;
}

type SessionListener = (signal: ScratchpadSignal, notice: string) => void;

export default defineFacet((host, self) => {
	serveToolSwitches(host, ScratchpadToolsKind, SCRATCHPAD_SWITCHES, ScratchpadSwitches);

	self.contribute(Http, {
		scripts: [MERMAID_SCRIPT_PATH],
		routes: {
			[`GET ${MERMAID_SCRIPT_PATH}`]: {
				handler: async () => {
					const bytes = await loadMermaidBundle();
					return {
						kind: "bytes",
						mime: "application/javascript; charset=utf-8",
						size: bytes.byteLength,
						headers: { "Cache-Control": "public, max-age=86400" },
						read: async (offset, length) => bytes.subarray(offset, offset + length),
					};
				},
			},
		},
	});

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
		const signal: ScratchpadSignal = doc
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

			return {
				signal: objSelf.derive([signal], ([v]) => v),
				pendingNotice: objSelf.derive([pendingNotice], ([v]) => v),
				rpc: createRpcDispatcher({
					session,
					principal,
					store,
					prefsStore,
					host: runtime.value.host,
					notify,
				}),
			};
		},
		{ admit: admitPresent },
	);
});
