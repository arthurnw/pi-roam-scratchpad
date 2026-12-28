// Worker facet for anw.scratchpad: registers code-mode agent tools (`anw__scratchpad__tools__*`)
// and passively injects pending user annotations & manual edits into the agent's prompt via thingHarness.

import {
	agentTool,
	arr,
	bool,
	contribute,
	defineFacet,
	type JsonValue,
	obj,
	oneOf,
	opt,
	type SessionId,
	str,
	unknown,
} from "@earendil-works/pi-roam/v1";
import { chord, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import {
	againWhen,
	answered,
	defineTool,
	managedPart,
	switchesTools,
	thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { SCRATCHPAD_SWITCHES, ScratchpadToolsKind, SessionScratchpad } from "./contract.ts";
import { scratchpadPlugin } from "./plugin.ts";
import type { RpcArgs, ScratchpadRpcOp } from "./rpc.ts";

type ScratchpadSwitch = (typeof SCRATCHPAD_SWITCHES)[number];

function scratchpadTools(session: SessionId) {
	const call = async <Op extends ScratchpadRpcOp>(
		op: Op,
		args: RpcArgs<Op>,
		context: Parameters<typeof chord>[1],
	): Promise<JsonValue> =>
		(await chord(
			async (ctx) => (await ctx.get(SessionScratchpad, { session })).rpc({ op, args }, ctx),
			context,
		)) as JsonValue;

	return {
		read: defineTool({
			name: agentTool(ScratchpadToolsKind.name, "read"),
			description:
				"Read this session's Scratchpad (outline, summary, and any pending user edits/annotations). Pass `full: true` to include the full JSON document.",
			parameters: obj({
				full: opt(bool()),
				markRead: opt(bool()),
			}),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => answered(await call("agentRead", args, context)),
		}),
		set: defineTool({
			name: agentTool(ScratchpadToolsKind.name, "set"),
			description:
				"Create or replace this session's Scratchpad with a title, optional subtitle, and array of typed blocks (markdown, checklist, table, decision, choice, inputs, board, acceptance, variants, metrics, code, diff, diagram, image, html, slideshow).",
			parameters: obj({
				title: opt(str({ max: 200 })),
				subtitle: opt(str({ max: 400 })),
				blocks: arr(unknown()),
				clearAnnotations: opt(bool()),
			}),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => answered(await call("agentSet", args, context)),
		}),
		upsert_block: defineTool({
			name: agentTool(ScratchpadToolsKind.name, "upsert_block"),
			description:
				"Insert or update a single typed Scratchpad block by its stable `id`, preserving existing annotations and manual user edits.",
			parameters: obj({
				block: unknown(),
				title: opt(str({ max: 200 })),
				subtitle: opt(str({ max: 400 })),
				pageId: opt(str({ max: 120 })),
				pageTitle: opt(str({ max: 80 })),
				position: opt(oneOf("start", "end")),
				afterBlockId: opt(str({ max: 120 })),
			}),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => answered(await call("agentUpsertBlock", args, context)),
		}),
		remove_block: defineTool({
			name: agentTool(ScratchpadToolsKind.name, "remove_block"),
			description: "Remove a block from this session's Scratchpad by `blockId`.",
			parameters: obj({ blockId: str({ min: 1, max: 120 }) }),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => answered(await call("agentRemoveBlock", args, context)),
		}),
		clear: defineTool({
			name: agentTool(ScratchpadToolsKind.name, "clear"),
			description: "Clear this session's Scratchpad.",
			parameters: obj({}),
			structuredOutputSchema: unknown(),
			execute: async (_args, _api, context) => answered(await call("agentClear", {}, context)),
		}),
		comment: defineTool({
			name: agentTool(ScratchpadToolsKind.name, "comment"),
			description: "Add an agent annotation on a Scratchpad block.",
			parameters: obj({
				blockId: str({ min: 1, max: 120 }),
				body: str({ min: 1, max: 8000 }),
				anchor: opt(unknown()),
			}),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => answered(await call("agentComment", args, context)),
		}),
		reply: defineTool({
			name: agentTool(ScratchpadToolsKind.name, "reply"),
			description: "Reply to an existing Scratchpad annotation thread by `annotationId`.",
			parameters: obj({
				annotationId: str({ min: 1, max: 120 }),
				body: str({ min: 1, max: 8000 }),
			}),
			structuredOutputSchema: unknown(),
			execute: async (args, _api, context) => answered(await call("agentReply", args, context)),
		}),
	} satisfies Record<ScratchpadSwitch, ReturnType<typeof defineTool>>;
}

export default defineFacet((host, self) => {
	switchesTools(self, ScratchpadToolsKind, {
		description:
			"Scratchpad: persistent interactive side-panel per session for plans, checklists, tables, decisions, diagrams, diffs, and HTML blocks, with two-way state and non-blocking annotations.",
		names: SCRATCHPAD_SWITCHES,
		seed: "Scratchpad",
	});

	contribute(host, scratchpadPlugin.id("agent"), (own) => {
		const session = own.registry(WorkerRuntime).value.session;
		const toolsBySwitch = scratchpadTools(session);
		const pad = own.get(SessionScratchpad, { session });

		thingHarness(own, ScratchpadToolsKind, (things) => {
			const nearest = things.at(-1);
			if (nearest === undefined || !nearest.ref.granted.has("use")) return {};
			const disabled = nearest.ref.disabled;
			if (!disabled) return {};
			const off = disabled.value;
			return {
				tools: SCRATCHPAD_SWITCHES.filter((name) => !off.includes(name)).map((name) => toolsBySwitch[name]),
				...managedPart(off),
				prompt: [
					{
						key: "scratchpad-pending",
						render: () => {
							const notice = pad.pendingNotice?.value ?? "";
							return notice.trim();
						},
					},
				],
				again: againWhen([disabled], (now) => now.join(",")),
			};
		});
	});
});
