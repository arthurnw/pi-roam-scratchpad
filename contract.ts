// Public contract for anw.scratchpad: the seeded agent tools kind and the session-scoped SessionScratchpad object.

import {
	int,
	method,
	nul,
	obj,
	oneOf,
	Server,
	SessionId,
	type Static,
	str,
	union,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { scratchpadPlugin } from "./plugin.ts";
import { SCRATCHPAD_RPC_OPS } from "./rpc.ts";

export { messages } from "./messages.ts";

/** The agent tools exposed under `anw__scratchpad__tools`. */
export const SCRATCHPAD_SWITCHES = [
	"read",
	"set",
	"upsert_block",
	"remove_block",
	"clear",
	"comment",
	"reply",
] as const;

/** Seeded configuration kind that enables Scratchpad tools and prompt annotations in sessions. */
export const ScratchpadToolsKind = scratchpadPlugin.thing("tools", toolSwitches(SCRATCHPAD_SWITCHES, "Scratchpad"));

/** Reactive update signal pushed to open clients whenever a session's scratchpad changes. */
export const ScratchpadSignal = obj({
	revision: int(),
	source: oneOf("agent", "user"),
	updatedAt: str(),
});

export type ScratchpadSignal = Static<typeof ScratchpadSignal>;

/** Session-scoped scratchpad server object: live revision signal, pending-updates notice, and RPC dispatcher. */
export const SessionScratchpad = scratchpadPlugin.remote("session", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		signal: union([ScratchpadSignal, nul()]),
		pendingNotice: str(),
		imageToken: str(),
	},
	methods: {
		rpc: method(obj({ op: oneOf(...SCRATCHPAD_RPC_OPS), args: unknown() }), unknown()),
	},
});
