// Page facet for anw.scratchpad: registers the ScratchpadPane side-part, a dedicated header button
// in every session to open Scratchpad on the right side, and mounts @arthurnw/scratchpad-ui's
// ScratchpadView wired over Chord's SessionScratchpad object.

import type { ScratchpadUpdateSignal } from "@arthurnw/scratchpad-core/schema";
import {
	createScratchpadMermaid,
	type ScratchpadAdapter,
	ScratchpadAdapterProvider,
	ScratchpadMarkdown,
	type ScratchpadMermaidApi,
	type ScratchpadRenderers,
	type ScratchpadTransport,
	ScratchpadView,
} from "@arthurnw/scratchpad-ui";
import { PersonalNotesEditor } from "@arthurnw/scratchpad-ui/personal-notes";
import { IconButton } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import { Files } from "@earendil-works/pi-roam/v1/files";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ErrorLine, NotAvailable, useAction, useHeld, useMessages, usePageView } from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { useDrawnPage } from "@earendil-works/pi-roam/v1/web/kit";
import { useConversationLocation } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	type ComposerButtonProps,
	composerPart,
	SessionParts,
	sidePart,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import * as LucideIcons from "lucide-react";
import { type ComponentType, useEffect, useMemo, useRef, useState } from "react";
import { SessionScratchpad } from "./contract.ts";
import { ScratchpadPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { scratchpadPlugin } from "./plugin.ts";
import { MERMAID_SCRIPT_PATH, noteImageUrl } from "./routes.ts";
import type { RpcArgs, RpcResult, ScratchpadRpcOp } from "./rpc.ts";
import "./scratchpad.css";

const SIGNAL_MEMBERS = ["signal", "imageToken"] as const;
const EMPTY_READ = [] as const;
const CODING_APP = "pi.coding.app";

type ComposerBridge = {
	readonly insert: (text: string) => void;
	readonly focus: () => void;
};

const composerBridges = new Map<SessionId, ComposerBridge>();

let mermaidLoadPromise: Promise<ScratchpadMermaidApi> | null = null;

function loadPiRoamMermaid(): Promise<ScratchpadMermaidApi> {
	if (typeof window === "undefined") {
		return Promise.reject(new Error("Mermaid requires a browser environment"));
	}
	const win = window as unknown as { mermaid?: ScratchpadMermaidApi };
	if (win.mermaid) return Promise.resolve(win.mermaid);
	if (!mermaidLoadPromise) {
		mermaidLoadPromise = new Promise<ScratchpadMermaidApi>((resolve, reject) => {
			const existing = document.querySelector<HTMLScriptElement>(`script[src="${MERMAID_SCRIPT_PATH}"]`);
			if (existing) {
				existing.addEventListener(
					"load",
					() => (win.mermaid ? resolve(win.mermaid) : reject(new Error("Mermaid did not initialize"))),
					{ once: true },
				);
				existing.addEventListener("error", () => reject(new Error("Failed to load Mermaid script")), {
					once: true,
				});
				return;
			}
			const script = document.createElement("script");
			script.src = MERMAID_SCRIPT_PATH;
			script.async = true;
			script.onload = () => {
				if (win.mermaid) resolve(win.mermaid);
				else reject(new Error("Mermaid did not initialize"));
			};
			script.onerror = () => reject(new Error("Failed to load Mermaid script"));
			document.head.appendChild(script);
		}).catch((err) => {
			mermaidLoadPromise = null;
			throw err;
		});
	}
	return mermaidLoadPromise;
}

const PiScratchpadMermaid = createScratchpadMermaid(loadPiRoamMermaid);

function ScratchpadIcon() {
	return (
		<svg
			aria-hidden="true"
			fill="none"
			height="16"
			stroke="currentColor"
			strokeLinecap="round"
			strokeLinejoin="round"
			strokeWidth="1.75"
			viewBox="0 0 24 24"
			width="16"
		>
			<rect height="18" rx="2" width="18" x="3" y="3" />
			<path d="M8 8h8" />
			<path d="M8 12h8" />
			<path d="M8 16h5" />
		</svg>
	);
}

function SimpleIcon({ name, fallback, className }: { name: string; fallback?: string; className?: string }) {
	const iconMap = LucideIcons as unknown as Record<string, ComponentType<{ className?: string }> | undefined>;
	const IconComp = iconMap[name];
	if (IconComp) return <IconComp className={className} />;
	return <span className={className}>{fallback ?? ""}</span>;
}

function SimpleDiff({ patch }: { patch: string; path: string; view?: "unified" | "split" }) {
	return <pre className="pi-scratchpad-diff">{patch}</pre>;
}

function CodeBlock({
	content,
	baseLine,
	selectedRange,
	onSelectLines,
}: {
	content: string;
	path: string;
	baseLine: number;
	themeMode: "light" | "dark";
	selectedRange?: { start: number; end: number } | null;
	onSelectLines?: (range: { start: number; end: number } | null) => void;
}) {
	const lines = useMemo(() => content.split("\n"), [content]);
	return (
		<pre className="pi-scratchpad-code">
			{lines.map((line, idx) => {
				const num = baseLine + idx;
				const selected =
					selectedRange != null &&
					num >= Math.min(selectedRange.start, selectedRange.end) &&
					num <= Math.max(selectedRange.start, selectedRange.end);
				return (
					<button
						className={selected ? "pi-scratchpad-code-line selected" : "pi-scratchpad-code-line"}
						key={num}
						onClick={(e) => {
							if (!onSelectLines) return;
							if (e.shiftKey && selectedRange) {
								onSelectLines({ start: selectedRange.start, end: num });
							} else if (selectedRange && selectedRange.start === num && selectedRange.end === num) {
								onSelectLines(null);
							} else {
								onSelectLines({ start: num, end: num });
							}
						}}
						type="button"
					>
						<span className="pi-scratchpad-code-num">{num}</span>
						<span className="pi-scratchpad-code-text">{line}</span>
					</button>
				);
			})}
		</pre>
	);
}

function readPiRoamDarkMode(): boolean {
	if (typeof document !== "undefined") {
		const scheme = document.documentElement.getAttribute("data-color-scheme");
		if (scheme === "dark") return true;
		if (scheme === "light") return false;
		if (document.documentElement.classList.contains("dark")) return true;
	}
	if (typeof window === "undefined") return true;
	return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true;
}

function usePiRoamDarkMode(): boolean {
	const [dark, setDark] = useState(readPiRoamDarkMode);
	useEffect(() => {
		if (typeof document === "undefined" || typeof window === "undefined") return;
		const sync = () => setDark(readPiRoamDarkMode());
		const observer = new MutationObserver(sync);
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["data-color-scheme", "class"],
		});
		const media = window.matchMedia?.("(prefers-color-scheme: dark)");
		media?.addEventListener("change", sync);
		return () => {
			observer.disconnect();
			media?.removeEventListener("change", sync);
		};
	}, []);
	return dark;
}

function ScratchpadHeaderButton() {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	if (!side) return null;
	return (
		<IconButton
			aria-label={t("openButton")}
			data-scratchpad-open=""
			onClick={() => side.open(ScratchpadPane, undefined)}
			title={t("openButton")}
		>
			<ScratchpadIcon />
		</IconButton>
	);
}

function ScratchpadPaneView({
	session,
	conversation,
}: {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
}) {
	const { overlap } = useAction();
	const dark = usePiRoamDarkMode();
	const hold = useHeld(SessionScratchpad, { session }, SIGNAL_MEMBERS);
	const location = useConversationLocation(session, conversation);
	const chosenLocation = location.kind === "ready" ? location.chosen : null;
	const filesHold = useHeld(
		Files,
		chosenLocation ? { workspace: session, machine: chosenLocation.machine } : undefined,
		EMPTY_READ,
	);
	const filesPlain = filesHold.kind === "ready" ? filesHold.held.plain : undefined;
	const filesFolder = chosenLocation?.folder;
	const filesRef = useRef({ plain: filesPlain, folder: filesFolder });
	filesRef.current = { plain: filesPlain, folder: filesFolder };
	const subscribers = useRef(new Set<(signal: ScratchpadUpdateSignal) => void>());
	const lastSignalKey = useRef<string | null>(null);

	const plain = hold.kind === "ready" ? hold.held.plain : undefined;
	const liveSignal = hold.kind === "ready" ? hold.held.data.signal : null;
	const imageToken = hold.kind === "ready" ? hold.held.data.imageToken : undefined;

	useEffect(() => {
		if (!liveSignal) return;
		const key = `${liveSignal.revision}:${liveSignal.source}:${liveSignal.updatedAt}`;
		if (lastSignalKey.current === key) return;
		lastSignalKey.current = key;
		const payload: ScratchpadUpdateSignal = {
			threadId: session,
			revision: liveSignal.revision,
			source: liveSignal.source,
		};
		for (const fn of subscribers.current) fn(payload);
	}, [liveSignal, session]);

	const adapter = useMemo<ScratchpadAdapter | null>(() => {
		if (!plain) return null;
		const rpc = async <Op extends ScratchpadRpcOp>(
			op: Op,
			...[args]: Record<string, never> extends RpcArgs<Op> ? [args?: RpcArgs<Op>] : [args: RpcArgs<Op>]
		): Promise<RpcResult<Op>> => {
			const res = await overlap((ctx) => plain.rpc({ op, args: args ?? {} }, ctx));
			if (res.kind === "failed") throw new Error(res.error);
			return res.value as RpcResult<Op>;
		};

		const transport: ScratchpadTransport = {
			get: () => rpc("get"),
			upsertBlock: (_sid, input) => rpc("upsertBlock", input),
			removeBlock: (_sid, blockId) => rpc("removeBlock", { blockId }),
			reorderBlocks: (_sid, blockIds, pageId) => rpc("reorderBlocks", { blockIds, pageId }),
			toggleChecklistItem: (_sid, blockId, itemId, status) =>
				rpc("toggleChecklistItem", { blockId, itemId, status }),
			editChecklist: (_sid, blockId, action) => rpc("editChecklist", { blockId, action }),
			updateMarkdown: (_sid, blockId, content) => rpc("updateMarkdown", { blockId, content }),
			updateTableCell: (_sid, blockId, rowIndex, colKey, value) =>
				rpc("updateTableCell", { blockId, rowIndex, colKey, value }),
			editTableRows: (_sid, blockId, action) => rpc("editTableRows", { blockId, action }),
			updateDecision: (_sid, blockId, patch) => rpc("updateDecision", { blockId, patch }),
			updateChoice: (_sid, blockId, questionId, patch) => rpc("updateChoice", { blockId, questionId, patch }),
			updateInputs: (_sid, blockId, values) => rpc("updateInputs", { blockId, values }),
			moveBoardCard: (_sid, blockId, cardId, targetColumnId, targetIndex) =>
				rpc("moveBoardCard", { blockId, cardId, targetColumnId, targetIndex }),
			updateAcceptanceStatus: (_sid, blockId, itemId, status) =>
				rpc("updateAcceptanceStatus", { blockId, itemId, status }),
			selectVariant: (_sid, blockId, selectedId) => rpc("selectVariant", { blockId, selectedId }),
			updateHtmlState: (_sid, blockId, state) => rpc("updateHtmlState", { blockId, state }),
			updateLayout: (_sid, layout, meta) => rpc("updateLayout", { layout, meta }),
			addAnnotation: (_sid, blockId, body, anchor, images) =>
				rpc("addAnnotation", { blockId, body, anchor, images }),
			updateAnnotation: (_sid, annotationId, patch) => rpc("updateAnnotation", { annotationId, patch }),
			updateAnnotationReply: (_sid, annotationId, replyId, patch) =>
				rpc("updateAnnotationReply", { annotationId, replyId, patch }),
			resolveAnnotation: (_sid, annotationId, resolved) => rpc("resolveAnnotation", { annotationId, resolved }),
			deleteAnnotation: (_sid, annotationId) => rpc("deleteAnnotation", { annotationId }),
			replyAnnotation: (_sid, annotationId, body, images) => rpc("replyAnnotation", { annotationId, body, images }),
			uploadNoteImage: (_sid, dataUrl) => rpc("uploadNoteImage", { dataUrl }),
			clearPendingEdits: () => rpc("clearPendingEdits"),
			clear: () => rpc("clear"),
			loadSnippet: async (_sid, requestedPath, from, to) => {
				const startLine = from && from > 0 ? from : 1;
				const { plain: files, folder } = filesRef.current;
				if (!files) return { content: "", path: requestedPath, startLine };
				const resolved =
					requestedPath.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(requestedPath) || !folder
						? requestedPath
						: `${folder.replace(/\/+$/, "")}/${requestedPath.replace(/^\/+/, "")}`;
				const res = await overlap((ctx) => files.read({ path: resolved }, ctx));
				if (res.kind === "failed" || res.value.kind !== "text") {
					return { content: "", path: requestedPath, startLine };
				}
				const allLines = res.value.text.split(/\r?\n/);
				const startIdx = Math.max(0, startLine - 1);
				const endIdx = to && to >= startLine ? Math.min(allLines.length, to) : allLines.length;
				return {
					content: allLines.slice(startIdx, endIdx).join("\n"),
					path: requestedPath,
					startLine,
				};
			},
			listRevisions: () => rpc("listRevisions"),
			restoreRevision: (_sid, revision) => rpc("restoreRevision", { revision }),
			addTask: (_sid, input) => rpc("addTask", { input }),
			updateTask: (_sid, taskId, patch) => rpc("updateTask", { taskId, patch }),
			removeTask: (_sid, taskId) => rpc("removeTask", { taskId }),
			reorderTasks: (_sid, taskIds) => rpc("reorderTasks", { taskIds }),
			getPrefs: () => rpc("getPrefs"),
			updatePrefs: (patch) => rpc("updatePrefs", { patch }),
			getPersonalNotes: () => rpc("getPersonalNotes"),
			savePersonalNotes: (_sid, html) => rpc("savePersonalNotes", { html }),
			subscribe: (_sid, onSignal) => {
				subscribers.current.add(onSignal);
				return () => {
					subscribers.current.delete(onSignal);
				};
			},
			resolveImageUrl: (_sid, src) => noteImageUrl(src, imageToken),
			resolveNoteImageUrl: (relPath) => noteImageUrl(relPath, imageToken),
		};

		const renderers: ScratchpadRenderers = {
			Markdown: ScratchpadMarkdown,
			Diff: SimpleDiff,
			Code: CodeBlock,
			Diagram: PiScratchpadMermaid,
			PersonalNotes: PersonalNotesEditor,
			Icon: SimpleIcon,
			codeTheme: { mode: dark ? "dark" : "light", name: dark ? "github-dark" : "github-light" },
		};

		return {
			transport,
			renderers,
			onInsertToChat: (text) => {
				const bridge = composerBridges.get(session);
				if (bridge) {
					bridge.insert(text);
					bridge.focus();
				} else {
					void navigator.clipboard.writeText(text).catch(() => undefined);
				}
			},
			onSendToAgent: async (text) => {
				await rpc("sendToAgent", { text });
			},
			onCopyText: async (text) => {
				try {
					await navigator.clipboard.writeText(text);
					return true;
				} catch {
					return false;
				}
			},
			onToastSuccess: () => undefined,
			onToastError: (fallbackMessage, error) => {
				console.warn("[anw.scratchpad]", fallbackMessage, error);
			},
		};
	}, [dark, imageToken, overlap, plain, session]);

	if (hold.kind === "loading") return <div className="pi-scratchpad-status">Loading Scratchpad…</div>;
	if (hold.kind === "unavailable") return <NotAvailable />;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (!adapter) return null;

	return (
		<div className="pi-scratchpad-root">
			<ScratchpadAdapterProvider adapter={adapter}>
				<ScratchpadView threadId={session} />
			</ScratchpadAdapterProvider>
		</div>
	);
}

function ScratchpadTitleBarButton({ where, insert, focus }: ComposerButtonProps) {
	const side = useSessionSide();
	const page = useDrawnPage(usePageView());
	const inCoding = page.kind === "app" && page.app.id === CODING_APP;
	const session = where.session;

	useEffect(() => {
		if (!session) return;
		const bridge: ComposerBridge = {
			insert: (text) => insert(text),
			focus,
		};
		composerBridges.set(session, bridge);
		return () => {
			if (composerBridges.get(session) === bridge) {
				composerBridges.delete(session);
			}
		};
	}, [session, insert, focus]);

	// Only CodingApp lacks a per-session SessionHeader; placed SessionFrames (e.g. Coordinator child threads)
	// already render ScratchpadHeaderButton in SessionHeader, and mounting a TitleBarItem there pops open the
	// desktop top bar and causes a full-page layout shift on enter/exit.
	if (!side || !inCoding) return null;
	return (
		<TitleBarItem id={scratchpadPlugin.id("open")}>
			<ScratchpadHeaderButton />
		</TitleBarItem>
	);
}

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	// Mounted in `below` (never overflows into mobile's `⋯` controls menu) since this only registers
	// the composer bridge and portals a CodingApp TitleBarItem.
	composerPart(self, {
		slot: "below",
		part: scratchpadPlugin.id("titlebar-button"),
		component: ScratchpadTitleBarButton,
	});
	self.contribute(SessionParts, [
		{ slot: "header", part: scratchpadPlugin.id("button"), component: ScratchpadHeaderButton },
		sidePart({
			token: ScratchpadPane,
			title: messages.message("title"),
			icon: ScratchpadIcon,
			component: ScratchpadPaneView,
			keepMounted: true,
		}),
	]);
});
